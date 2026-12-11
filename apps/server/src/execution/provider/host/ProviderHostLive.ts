import {
  executionPermitPortDefaultLayer,
  McpEndpointPort,
  ModelAuthPort,
  ResourceTrackerPort,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import * as ProviderMcpCredentialPort from "@exodus/provider-core/server/ProviderMcpCredentialPort";
import { ProviderCredentialError } from "@exodus/provider-core/server/errors";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import { resolveAttachmentPath } from "../../../content/attachment/attachmentStore.ts";
import * as ServerSecretStore from "../../../access/secrets/ServerSecretStore.ts";
import * as LocalPiProcessResources from "../../../host/diagnostics/LocalPiProcessResources.ts";
import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import * as ServerLifecycleEvents from "../../../platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as DocumentText from "../../../content/attachment/DocumentText.ts";
import * as ModelManifest from "../catalog/ModelManifest.ts";
import * as ProviderCredentialStore from "../credentials/ProviderCredentialStore.ts";

const createCredentialAccessor =
  (secrets: ServerSecretStore.ServerSecretStore["Service"], digest: Digest.Digest["Service"]) =>
  (namespace: Parameters<typeof ProviderCredentialStore.make>[0], bindingId: string) =>
    ProviderCredentialStore.make(namespace, bindingId).pipe(
      Effect.map((store) => ({
        binding: store.binding,
        get: store.get.pipe(
          Effect.mapError((cause) => new ProviderCredentialError({ operation: "get", cause })),
        ),
        set: (credentials: Uint8Array) =>
          store
            .set(credentials)
            .pipe(
              Effect.mapError((cause) => new ProviderCredentialError({ operation: "set", cause })),
            ),
        remove: store.remove.pipe(
          Effect.mapError((cause) => new ProviderCredentialError({ operation: "remove", cause })),
        ),
      })),
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Effect.provideService(Digest.Digest, digest),
    );

const layerResourceTrackerPort = Layer.effect(
  ResourceTrackerPort,
  Effect.gen(function* () {
    const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
    const localPi = yield* Effect.serviceOption(LocalPiProcessResources.LocalPiProcessResources);
    return {
      trackAgent: Option.match(portDiscovery, {
        onNone: () => () => () => {},
        onSome: (discovery) => discovery.trackAgent,
      }),
      trackLocalPiRoot: Option.match(localPi, {
        onNone: () => () => Effect.succeed(Effect.void),
        onSome: (resources) => resources.acquire,
      }),
    };
  }),
);

const layerModelAuthPort = Layer.effect(
  ModelAuthPort,
  Effect.gen(function* () {
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const digest = yield* Digest.Digest;
    const credentials = createCredentialAccessor(secrets, digest);
    const locks = new Map<string, Semaphore.Semaphore>();
    const withKeyedLock: ModelAuthPort["Service"]["withKeyedLock"] = (key, task) => {
      let lock = locks.get(key);
      if (!lock) {
        lock = Semaphore.makeUnsafe(1);
        locks.set(key, lock);
      }
      return lock.withPermits(1)(task);
    };
    return { credentials, withKeyedLock };
  }),
);

const layerMcpEndpointPort = Layer.effect(
  McpEndpointPort,
  Effect.gen(function* () {
    const cred = Option.getOrUndefined(
      yield* Effect.serviceOption(ProviderMcpCredentialPort.ProviderMcpCredentialPort),
    );
    const sess = Option.getOrUndefined(
      yield* Effect.serviceOption(McpProviderSessions.McpProviderSessions),
    );
    const missingCred: McpEndpointPort["Service"]["issue"] = () =>
      Effect.die(new Error("McpEndpointPort.issue requires ProviderMcpCredentialPort."));
    const noopVoid = () => Effect.void;
    return {
      issue: cred ? cred.issue : missingCred,
      setActive: sess ? sess.set : noopVoid,
      clearActive: sess ? sess.clear : noopVoid,
      touch: cred ? cred.touch : noopVoid,
      revokeSession: cred ? cred.revokeProviderSession : noopVoid,
      revokeThread: cred ? cred.revokeThread : noopVoid,
    };
  }),
);

export const layerHostPorts = Layer.mergeAll(
  executionPermitPortDefaultLayer,
  layerResourceTrackerPort,
  layerModelAuthPort,
  layerMcpEndpointPort,
);

export const layer = Layer.effect(
  ProviderHost.ProviderHost,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const digest = yield* Digest.Digest;
    const fileSystem = yield* FileSystem.FileSystem;
    const credentials = createCredentialAccessor(secrets, digest);
    // Optional so standalone provider layers in tests probe at once.
    const lifecycleEvents = yield* Effect.serviceOption(
      ServerLifecycleEvents.ServerLifecycleEvents,
    );
    // Optional so hosts built without the preview layer still construct.
    const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
    const localPi = yield* Effect.serviceOption(LocalPiProcessResources.LocalPiProcessResources);
    // Optional like the services above; without it the bundled policy still applies.
    const manifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);
    const currentManifest = Option.match(manifest, {
      onNone: () => Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      onSome: (service) => service.current,
    });
    return ProviderHost.ProviderHost.of({
      compatibility: Effect.fn("ProviderHost.compatibility")(function* (driver, version) {
        return ModelManifest.providerCompatibility(yield* currentManifest, driver, version);
      }),
      paths: {
        cwd: config.cwd,
        baseDir: config.baseDir,
        stateDir: config.stateDir,
        providerStatusCacheDir: config.providerStatusCacheDir,
        attachmentsDir: config.attachmentsDir,
      },
      settings: {
        get: serverSettings.getSettings,
        withSnapshot: serverSettings.withSettingsSnapshot,
        changes: serverSettings.streamChanges,
        subscribe: serverSettings.subscribeChanges,
      },
      shouldRunBackgroundWork: backgroundPolicy.shouldRunScopeWork,
      ...Option.match(lifecycleEvents, {
        onNone: () => ({}),
        onSome: (events) => ({ awaitServerReady: events.awaitReady }),
      }),
      ...Option.match(portDiscovery, {
        onNone: () => ({}),
        onSome: (discovery) => ({ trackAgent: discovery.trackAgent }),
      }),
      ...Option.match(localPi, {
        onNone: () => ({}),
        onSome: (resources) => ({ trackLocalPiRoot: resources.acquire }),
      }),
      resolveAttachmentPath: (attachment) =>
        resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment }),
      // DocumentText owns the path-resolution span.
      resolveExtractedTextPath: Effect.fnUntraced(
        function* (path) {
          return yield* DocumentText.resolveExtractedTextPath(path);
        },
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      ),
      credentials: Effect.fn("ProviderHost.credentials")(credentials),
    });
  }),
);
