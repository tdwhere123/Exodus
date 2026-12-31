import { msg } from "gt-i18n";
import { detailFromError, translatableDetail } from "../../diagnostics/translatable.ts";
import type { DesktopSshEnvironmentTarget } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  generateHostChallengeNonce,
  resolveRemotePairingTarget,
  verifyHostChallengeSignature,
} from "@exodus/shared/remote";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";

import {
  bootstrapRemoteBearerSession,
  exchangeRemoteDpopAccessToken,
} from "../../../access/session/remote.ts";
import { deriveWsBaseUrl, environmentEndpointUrl, normalizeHttpBaseUrl } from "../endpoint.ts";
import {
  fetchRemoteEnvironmentDescriptor,
  requestRemoteHostChallenge,
} from "../descriptor.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  type ConnectionCatalogEntry,
  type ConnectionCredential,
  DpopConnectionCredential,
  SshConnectionProfile,
  SshConnectionRegistration,
} from "../model/catalog.ts";
import * as ConnectionCredentialStore from "../storage/credentialStore.ts";
import { mapRemoteEnvironmentError } from "../model/errors.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  SshConnectionTarget,
  type ConnectionAttemptError,
} from "../model/model.ts";
import * as Persistence from "../storage/persistence.ts";
import * as EnvironmentRegistry from "../supervisor/registry.ts";
import { orchestrationProtocolCompatibilityError } from "../model/compatibility.ts";
import { connectionRoutes, routeEntry, sshTargetKey } from "../model/routes.ts";

export interface PairingConnectionInput {
  readonly pairingUrl?: string;
  readonly host?: string;
  readonly pairingCode?: string;
  readonly expectedEnvironmentId?: EnvironmentId;
}

export interface SshConnectionInput {
  readonly target: DesktopSshEnvironmentTarget;
  readonly label?: string;
  readonly expectedEnvironmentId?: EnvironmentId;
}

export interface BearerConnectionUpdateInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly httpBaseUrl: string;
}

export class ConnectionOnboarding extends Context.Service<
  ConnectionOnboarding,
  {
    readonly registerPairing: (
      input: PairingConnectionInput,
    ) => Effect.Effect<
      EnvironmentId,
      ConnectionAttemptError | Persistence.ConnectionPersistenceError
    >;
    readonly registerSsh: (
      input: SshConnectionInput,
    ) => Effect.Effect<
      EnvironmentId,
      ConnectionAttemptError | Persistence.ConnectionPersistenceError
    >;
    readonly updateBearer: (
      input: BearerConnectionUpdateInput,
    ) => Effect.Effect<void, ConnectionAttemptError | Persistence.ConnectionPersistenceError>;
    /** Whether `host` answers this device as `environmentId`. Nothing is sent but the question. */
    readonly reaches: (input: {
      readonly host: string;
      readonly environmentId: EnvironmentId;
    }) => Effect.Effect<boolean>;
  }
>()("@exodus/client-runtime/host/connection/lifecycle/onboarding/ConnectionOnboarding") {}

const resolvePairingTarget = Effect.fn("clientRuntime.connection.onboarding.resolvePairingTarget")(
  function* (input: PairingConnectionInput) {
    return yield* Effect.try({
      try: () => resolveRemotePairingTarget(input),
      catch: (cause) =>
        new ConnectionBlockedError({
          reason: "configuration",
          ...(cause instanceof Error
            ? detailFromError(cause)
            : translatableDetail(msg("The pairing details are invalid."))),
        }),
    });
  },
);

function bearerConnectionId(environmentId: EnvironmentId, httpBaseUrl: string): string {
  return `bearer:${environmentId}:${new URL(httpBaseUrl).origin}`;
}

function differentMachineError(label: string) {
  return new ConnectionBlockedError({
    reason: "configuration",
    ...translatableDetail(
      msg(
        "That address reaches {host}, a different machine. Add it as its own environment instead.",
        { host: label },
      ),
    ),
  });
}

const hostIdentityVerificationFailedError = () =>
  new ConnectionBlockedError({
    reason: "authentication",
    ...translatableDetail(msg("Host identity verification failed. Pairing was aborted.")),
    hop: "server",
  });

const probePairingCandidateUrls = Effect.fn(
  "clientRuntime.connection.onboarding.probePairingCandidateUrls",
)(function* (candidateUrls: ReadonlyArray<string>) {
  let firstError: ConnectionAttemptError | null = null;
  for (const httpBaseUrl of candidateUrls) {
    const attempt = yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }).pipe(
      Effect.mapError(mapRemoteEnvironmentError),
      Effect.result,
    );
    if (attempt._tag === "Success") {
      return { httpBaseUrl, wsBaseUrl: deriveWsBaseUrl(httpBaseUrl), descriptor: attempt.success };
    }
    if (firstError === null) firstError = attempt.failure;
  }
  return yield* (
    firstError ??
    new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(msg("The pairing details are invalid.")),
    })
  );
});

export const verifyPairingHostIdentity = Effect.fn(
  "clientRuntime.connection.onboarding.verifyPairingHostIdentity",
)(function* (input: {
  readonly httpBaseUrl: string;
  readonly environmentId: EnvironmentId;
  readonly expectedFingerprint: string;
}) {
  const nonce = generateHostChallengeNonce();
  const challenge = yield* requestRemoteHostChallenge({
    httpBaseUrl: input.httpBaseUrl,
    nonce,
  }).pipe(Effect.mapError(() => hostIdentityVerificationFailedError()));
  const verification = yield* Effect.promise(() =>
    verifyHostChallengeSignature({
      expectedEnvironmentId: input.environmentId,
      expectedFingerprint: input.expectedFingerprint,
      expectedNonce: nonce,
      environmentId: challenge.environmentId,
      nonce: challenge.nonce,
      publicKey: challenge.publicKey,
      fingerprint: challenge.fingerprint,
      signature: challenge.signature,
    }),
  );
  if (!verification.ok) {
    return yield* hostIdentityVerificationFailedError();
  }
});

export const preparePairingRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.preparePairingRegistration",
)(function* (input: PairingConnectionInput) {
  const target = yield* resolvePairingTarget(input);
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const candidateUrls = [
    target.httpBaseUrl,
    ...(target.fallbackHttpBaseUrls ?? []).filter((url) => url !== target.httpBaseUrl),
  ];
  const probed = yield* probePairingCandidateUrls(candidateUrls);
  const { descriptor, httpBaseUrl, wsBaseUrl } = probed;
  const expectedEnvId = input.expectedEnvironmentId ?? target.expectedEnvironmentId;
  // Checked before redeeming the one-time code, so a wrong link is not spent.
  if (expectedEnvId !== undefined && descriptor.environmentId !== expectedEnvId) {
    return yield* differentMachineError(descriptor.label);
  }
  // Silently verify Host Ed25519 identity challenge BEFORE spending the one-time pairing code.
  const expectedFingerprint = target.hostKeyFingerprint ?? descriptor.hostKeyFingerprint;
  if (expectedFingerprint !== undefined) {
    yield* verifyPairingHostIdentity({
      httpBaseUrl,
      environmentId: descriptor.environmentId,
      expectedFingerprint,
    });
  }
  const connectionId = bearerConnectionId(descriptor.environmentId, httpBaseUrl);
  const route = {
    target: new BearerConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl,
      wsBaseUrl,
    }),
  };
  // The registry checks again under its lease; this early check keeps a refused code unspent.
  if (expectedEnvId === undefined) {
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* registry.assertKnownAddress({ ...route, profile: Option.some(route.profile) });
  }
  const compatibilityError = orchestrationProtocolCompatibilityError(descriptor);
  // An outdated server is still saved so it can be updated from this client.
  if (compatibilityError !== null && compatibilityError.serverUpdateRequired !== true) {
    return yield* compatibilityError;
  }
  // A key-bound session renews itself, but only on a host that can renew it. The proof is made
  // before the one-time code is sent, so a device that cannot sign keeps the code for bearer.
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const dpopProof =
    descriptor.capabilities.accessTokenRenewal === true && Option.isSome(signer)
      ? yield* signer.value
          .createProof({
            method: "POST",
            url: environmentEndpointUrl(httpBaseUrl, "/oauth/token"),
          })
          .pipe(Effect.option)
      : Option.none<string>();
  if (Option.isSome(dpopProof)) {
    const access = yield* exchangeRemoteDpopAccessToken({
      httpBaseUrl,
      credential: target.credential,
      clientMetadata: presentation.metadata,
      dpopProof: dpopProof.value,
    }).pipe(Effect.mapError(mapRemoteEnvironmentError));
    return new BearerConnectionRegistration({
      ...route,
      credential: new DpopConnectionCredential({
        accessToken: access.access_token,
        expiresAtEpochMs: (yield* Clock.currentTimeMillis) + access.expires_in * 1_000,
      }),
    });
  }
  const access = yield* bootstrapRemoteBearerSession({
    httpBaseUrl,
    credential: target.credential,
    clientMetadata: presentation.metadata,
  }).pipe(Effect.mapError(mapRemoteEnvironmentError));

  return new BearerConnectionRegistration({
    ...route,
    credential: new BearerConnectionCredential({
      token: access.access_token,
    }),
  });
});

const registerPairingConnection = Effect.fn(
  "clientRuntime.connection.onboarding.registerPairingConnection",
)(function* (input: PairingConnectionInput) {
  const target = yield* resolvePairingTarget(input);
  const registration = yield* preparePairingRegistration(input);
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const knownAddressOnly =
    input.expectedEnvironmentId === undefined && target.expectedEnvironmentId === undefined;
  if (!(yield* registry.register(registration, { knownAddressOnly }))) {
    return registration.target.environmentId;
  }
  // Register fallback routes from unified pairing keys so steady reconnect fails over seamlessly.
  const allCandidateUrls = [target.httpBaseUrl, ...(target.fallbackHttpBaseUrls ?? [])];
  for (const fallbackHttpBaseUrl of allCandidateUrls) {
    if (fallbackHttpBaseUrl === registration.profile.httpBaseUrl) continue;
    const fallbackConnectionId = bearerConnectionId(
      registration.target.environmentId,
      fallbackHttpBaseUrl,
    );
    yield* registry
      .register(
        new BearerConnectionRegistration({
          target: new BearerConnectionTarget({
            environmentId: registration.target.environmentId,
            label: registration.target.label,
            connectionId: fallbackConnectionId,
          }),
          profile: new BearerConnectionProfile({
            connectionId: fallbackConnectionId,
            environmentId: registration.target.environmentId,
            label: registration.target.label,
            httpBaseUrl: fallbackHttpBaseUrl,
            wsBaseUrl: deriveWsBaseUrl(fallbackHttpBaseUrl),
          }),
          credential: registration.credential,
        }),
        { knownAddressOnly: false },
      )
      .pipe(Effect.catch(() => Effect.void));
  }
  yield* registry.setCompatibility(registration.target.environmentId, null);
  yield* registry
    .setEnabled(registration.target.environmentId, true)
    .pipe(Effect.catchTags({ EnvironmentNotRegisteredError: () => Effect.void }));
  return registration.target.environmentId;
});

const REACHABILITY_TIMEOUT_MS = 6_000;

const reachesEnvironment = Effect.fn("clientRuntime.connection.onboarding.reachesEnvironment")(
  function* (input: { readonly host: string; readonly environmentId: EnvironmentId }) {
    const httpBaseUrl = yield* Effect.try({
      try: () => normalizeHttpBaseUrl(input.host),
      catch: () =>
        new ConnectionBlockedError({
          reason: "configuration",
          ...translatableDetail(msg("The environment URL is invalid.")),
        }),
    });
    const descriptor = yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl,
      timeoutMs: REACHABILITY_TIMEOUT_MS,
    });
    return descriptor.environmentId === input.environmentId;
  },
  Effect.orElseSucceed(() => false),
);

const isBearerProfile = Schema.is(BearerConnectionProfile);

const updateBearerConnection = Effect.fn(
  "clientRuntime.connection.onboarding.updateBearerConnection",
)(function* (input: BearerConnectionUpdateInput) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const saved = (yield* SubscriptionRef.get(registry.entries)).get(input.environmentId);
  const route =
    saved === undefined
      ? undefined
      : connectionRoutes(saved).find(
          (candidate) => candidate.target._tag === "BearerConnectionTarget",
        );
  const entry = saved === undefined || route === undefined ? saved : routeEntry(saved, route);
  const credential =
    entry?.target._tag === "BearerConnectionTarget"
      ? yield* credentials.get(entry.target.connectionId)
      : Option.none();
  const registration = yield* prepareBearerConnectionUpdate({
    input,
    entry: Option.fromUndefinedOr(entry),
    credential,
  });
  yield* registry.register(registration);
});

export const prepareBearerConnectionUpdate = Effect.fn(
  "clientRuntime.connection.onboarding.prepareBearerConnectionUpdate",
)(function* (options: {
  readonly input: BearerConnectionUpdateInput;
  readonly entry: Option.Option<ConnectionCatalogEntry>;
  readonly credential: Option.Option<ConnectionCredential>;
}) {
  const entry = Option.getOrNull(options.entry);
  if (
    entry === undefined ||
    entry === null ||
    entry.target._tag !== "BearerConnectionTarget" ||
    Option.isNone(entry.profile) ||
    !isBearerProfile(entry.profile.value)
  ) {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(msg("Only saved bearer environments can be edited.")),
    });
  }

  const credential = options.credential;
  if (Option.isNone(credential)) {
    return yield* new ConnectionBlockedError({
      reason: "authentication",
      ...translatableDetail(msg("The saved bearer credential is unavailable.")),
    });
  }

  const label = options.input.label.trim();
  if (label === "") {
    return yield* new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(msg("Environment label cannot be empty.")),
    });
  }
  const httpBaseUrl = yield* Effect.try({
    try: () => normalizeHttpBaseUrl(options.input.httpBaseUrl),
    catch: (cause) =>
      new ConnectionBlockedError({
        reason: "configuration",
        ...(cause instanceof Error
          ? detailFromError(cause)
          : translatableDetail(msg("The environment URL is invalid."))),
      }),
  });
  const connectionId = entry.target.connectionId;
  return new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: options.input.environmentId,
      label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: options.input.environmentId,
      label,
      httpBaseUrl,
      wsBaseUrl: deriveWsBaseUrl(httpBaseUrl),
    }),
    credential: credential.value,
  });
});

export const prepareSshRegistration = Effect.fn(
  "clientRuntime.connection.onboarding.prepareSshRegistration",
)(function* (input: SshConnectionInput) {
  const gateway = yield* ClientCapabilities.SshEnvironmentGateway;
  const provisioned = yield* gateway.provision(input.target, input.expectedEnvironmentId);
  const connectionId = `ssh:${provisioned.environmentId}:${sshTargetKey(provisioned.bootstrap.target)}`;
  const label = input.label?.trim() || provisioned.label || provisioned.bootstrap.target.alias;

  return new SshConnectionRegistration({
    target: new SshConnectionTarget({
      environmentId: provisioned.environmentId,
      label,
      connectionId,
    }),
    profile: new SshConnectionProfile({
      connectionId,
      environmentId: provisioned.environmentId,
      label,
      target: provisioned.bootstrap.target,
    }),
    credential: new BearerConnectionCredential({ token: provisioned.bearerToken }),
  });
});

const registerSshConnection = Effect.fn(
  "clientRuntime.connection.onboarding.registerSshConnection",
)(function* (input: SshConnectionInput) {
  const registration = yield* prepareSshRegistration(input);
  if (
    input.expectedEnvironmentId !== undefined &&
    registration.target.environmentId !== input.expectedEnvironmentId
  ) {
    return yield* differentMachineError(registration.target.label);
  }
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  yield* registry.register(registration, {
    knownAddressOnly: input.expectedEnvironmentId === undefined,
  });
  return registration.target.environmentId;
});

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const presentation = yield* ClientCapabilities.ClientPresentation;
  const httpClient = yield* HttpClient.HttpClient;
  const ssh = yield* ClientCapabilities.SshEnvironmentGateway;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;

  // Provisioning retains the delegated onboarding operation spans.
  return ConnectionOnboarding.of({
    registerPairing: Effect.fnUntraced(
      function* (input) {
        return yield* registerPairingConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.ClientPresentation, presentation),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
    registerSsh: Effect.fnUntraced(
      function* (input) {
        return yield* registerSshConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ClientCapabilities.SshEnvironmentGateway, ssh),
    ),
    updateBearer: Effect.fnUntraced(
      function* (input) {
        return yield* updateBearerConnection(input);
      },
      Effect.provideService(EnvironmentRegistry.EnvironmentRegistry, registry),
      Effect.provideService(ConnectionCredentialStore.ConnectionCredentialStore, credentials),
    ),
    reaches: Effect.fnUntraced(
      function* (input) {
        return yield* reachesEnvironment(input);
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
    ),
  });
});

export const layer = Layer.effect(ConnectionOnboarding, make);
