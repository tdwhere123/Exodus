import {
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  type ServerSettings as HostSettings,
} from "@exodus/contracts/host";
import {
  ExecutionHostProfile,
  ExecutionHostRequestError,
  type ExecutionHostList,
  type ExecutionHostProfile as ExecutionHostProfileValue,
} from "@exodus/contracts/host/execution-hosts";
import { EnvironmentId, ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import * as PhysicalResourceAdmission from "../../admission/resourceAdmission.ts";
import * as ServerEnvironment from "../endpoints/ServerEnvironment.ts";
import * as HostResources from "../../perception/telemetry/HostResources.ts";
import * as ServerSettings from "../../settings/serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as SshManagedPeer from "./SshManagedPeer.ts";

const HOST_PROFILE_CACHE_TTL_MS = 30_000;

export const hostProfileCacheFresh = (sampledAt: number, now: number) =>
  now - sampledAt < HOST_PROFILE_CACHE_TTL_MS;

const OCCUPYING_PHASES = new Set([
  "reserved",
  "launching",
  "running",
  "draining",
  "cleanup_unknown",
]);

const decodeProfile = Schema.decodeUnknownEffect(ExecutionHostProfile);

const notFound = (environmentId: string) =>
  new ExecutionHostRequestError({
    code: "not_found",
    message: `No execution host is registered as ${environmentId}.`,
  });

const localPiReadiness = (settings: HostSettings): ExecutionHostProfileValue["piReadiness"] => {
  // Settings can rule Pi out; enabling a driver does not attest its executable or transport.
  if (
    resolveProjectProviderInstanceEnabled(settings, null, ProviderInstanceId.make("pi")) ||
    Object.values(settings.providerInstances).some(resolveProviderInstanceEnabled)
  ) {
    return "unknown";
  }
  for (const [project, overrides] of Object.entries(settings.projectSettingsOverrides)) {
    for (const id of Object.keys(overrides.providerInstances ?? {})) {
      if (
        resolveProjectProviderInstanceEnabled(
          settings,
          ProjectId.make(project),
          ProviderInstanceId.make(id),
        )
      ) {
        return "unknown";
      }
    }
  }
  return "unconfigured";
};

export const readLocalHostProfile = Effect.fn("ExecutionHostRegistry.readLocal")(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const resources = yield* HostResources.HostResources;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* Effect.serviceOption(
    PhysicalResourceAdmission.PhysicalResourceAdmission,
  );
  const descriptor = yield* environment.getDescriptor;
  const snapshot = yield* resources.read;
  const admissionSnapshot = Option.isSome(admission)
    ? yield* SubscriptionRef.get(admission.value.snapshot)
    : null;
  const waiting =
    admissionSnapshot?.operations.some((operation) => operation.phase === "waiting") ?? false;
  const busy =
    admissionSnapshot?.operations.some((operation) => OCCUPYING_PHASES.has(operation.phase)) ??
    false;
  const freshness = snapshot.freshness.status;
  const memoryKnown = freshness !== "unknown" && snapshot.totalMemoryBytes > 0;
  const ratio = memoryKnown ? snapshot.availableMemoryBytes / snapshot.totalMemoryBytes : 1;
  const pressure = waiting
    ? "critical"
    : !memoryKnown
      ? "unknown"
      : ratio < 0.1
        ? "critical"
        : ratio < 0.25
          ? "elevated"
          : "normal";
  const settings = yield* settingsService.getSettings.pipe(Effect.option);
  const piReadiness = Option.isNone(settings) ? "unknown" : localPiReadiness(settings.value);
  const projectRows = yield* sql<{ readonly project_id: string; readonly title: string }>`
    SELECT project_id, title FROM projection_projects
    WHERE deleted_at IS NULL
    ORDER BY created_at ASC, project_id ASC
  `.pipe(Effect.orDie);
  const label = descriptor.label.trim() || "This machine";
  return yield* decodeProfile({
    environmentId: descriptor.environmentId,
    access: "local",
    presence: "online",
    label,
    os: descriptor.platform.os,
    arch: descriptor.platform.arch,
    piReadiness,
    projects: projectRows.flatMap((row) => {
      const title = row.title.trim();
      if (title.length === 0 || row.project_id.trim().length === 0) return [];
      return [{ projectId: ProjectId.make(row.project_id), title }];
    }),
    resources: {
      availableMemoryBytes: memoryKnown ? snapshot.availableMemoryBytes : null,
      totalMemoryBytes: memoryKnown ? snapshot.totalMemoryBytes : null,
      pressure,
      heavyAdmissionFreeSlots: admissionSnapshot === null ? null : busy ? 0 : 1,
      sampledAt: snapshot.sampledAt,
      freshness,
    },
  }).pipe(Effect.orDie);
});

const offlineProfile = (
  environmentId: string,
  access: ExecutionHostProfileValue["access"],
  label: string,
): ExecutionHostProfileValue => ({
  environmentId: environmentId === "local" ? "local" : EnvironmentId.make(environmentId),
  access,
  presence: "offline",
  label,
  os: null,
  arch: null,
  piReadiness: "unknown",
  projects: [],
  resources: null,
});

export class ExecutionHostRegistry extends Context.Service<
  ExecutionHostRegistry,
  {
    readonly list: () => Effect.Effect<ExecutionHostList, ExecutionHostRequestError>;
    readonly resources: (
      environmentId: string,
    ) => Effect.Effect<ExecutionHostProfileValue, ExecutionHostRequestError>;
  }
>()("@exodus/server/host/connection/peer/ExecutionHostRegistry") {}

const make = Effect.gen(function* () {
  const cache = new Map<
    string,
    { readonly at: number; readonly profile: ExecutionHostProfileValue }
  >();
  const peers = yield* PeerLinks.PeerLinks;
  const ssh = yield* SshManagedPeer.SshManagedPeer;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const http = yield* HttpClient.HttpClient;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const resourcesService = yield* HostResources.HostResources;
  const sql = yield* SqlClient.SqlClient;
  const runLocal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(HostResources.HostResources, resourcesService),
      Effect.provideService(ServerSettings.ServerSettingsService, settingsService),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.provideService(ServerEnvironment.ServerEnvironment, environment),
      Effect.provideService(HttpClient.HttpClient, http),
    );

  const linkedEnabled = settingsService.getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );

  const remember = (profile: ExecutionHostProfileValue) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        cache.set(profile.environmentId, { at: now, profile });
        return profile;
      }),
    );

  const cached = (environmentId: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((now) => {
        const hit = cache.get(environmentId);
        return hit !== undefined && hostProfileCacheFresh(hit.at, now) ? hit.profile : undefined;
      }),
    );

  const fetchRemote = Effect.fn("ExecutionHostRegistry.fetchRemote")(function* (
    environmentId: string,
    access: ExecutionHostProfileValue["access"],
    label: string,
  ) {
    const resolved = yield* peers.resolve(EnvironmentId.make(environmentId)).pipe(
      Effect.mapError(
        (error) =>
          new ExecutionHostRequestError({
            code: error.reason === "disabled" ? "linked_environments_disabled" : "ssh_failed",
            message: error.message,
          }),
      ),
    );
    const url = new URL("/api/peer-link/host-profile", resolved.url).toString();
    const profile = yield* http
      .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(resolved.token)))
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.flatMap(decodeProfile),
        Effect.scoped,
        Effect.timeout("10 seconds"),
        Effect.orElseSucceed(() => offlineProfile(environmentId, access, label)),
      );
    if (profile.presence === "offline") return profile;
    return {
      ...profile,
      environmentId: EnvironmentId.make(environmentId),
      access,
      presence: "online" as const,
    };
  });

  const disabledSsh = (node: {
    readonly environmentId: string;
    readonly alias: string;
  }): ExecutionHostProfileValue => {
    cache.delete(node.environmentId);
    return {
      environmentId: EnvironmentId.make(node.environmentId),
      access: "ssh_managed",
      presence: "disabled",
      label: node.alias,
      os: null,
      arch: null,
      piReadiness: "unknown",
      projects: [],
      resources: null,
    };
  };

  const resources = Effect.fn("ExecutionHostRegistry.resources")(function* (environmentId: string) {
    const localId = yield* environment.getEnvironmentId;
    const sshNodes = yield* ssh.listEnabled();
    const sshNode = sshNodes.find((node) => node.environmentId === environmentId);
    if (sshNode !== undefined && sshNode.cleanup === "pending") return disabledSsh(sshNode);
    if (environmentId === "local" || environmentId === localId) {
      const fresh = yield* cached(environmentId);
      if (fresh !== undefined) return fresh;
      return yield* remember(yield* runLocal(readLocalHostProfile()));
    }
    if (sshNode !== undefined) {
      const fresh = yield* cached(environmentId);
      if (fresh !== undefined) return fresh;
      yield* ssh.reconnect(environmentId);
      return yield* remember(yield* fetchRemote(environmentId, "ssh_managed", sshNode.alias));
    }
    const names = yield* peers.names.pipe(Effect.orElseSucceed(() => []));
    const peer = names.find((name) => name.environmentId === environmentId);
    if (peer === undefined) {
      cache.delete(environmentId);
      return yield* notFound(environmentId);
    }
    const fresh = yield* cached(environmentId);
    if (fresh !== undefined) return fresh;
    return yield* remember(yield* fetchRemote(environmentId, "peer_direct", peer.label));
  });

  const list = Effect.fn("ExecutionHostRegistry.list")(function* () {
    const local = yield* runLocal(readLocalHostProfile());
    const enabled = yield* linkedEnabled;
    const sshNodes = yield* ssh.listEnabled();
    const sshIds = new Set(sshNodes.map((node) => node.environmentId));
    const sshHosts = yield* Effect.forEach(sshNodes, (node) =>
      Effect.gen(function* () {
        if (node.environmentId === local.environmentId) return undefined;
        if (node.cleanup === "pending") return disabledSsh(node);
        const fresh = yield* cached(node.environmentId);
        if (fresh !== undefined) return fresh;
        const stub: ExecutionHostProfileValue = {
          environmentId: EnvironmentId.make(node.environmentId),
          access: "ssh_managed",
          presence: !enabled ? "disabled" : "unknown",
          label: node.alias,
          os: null,
          arch: null,
          piReadiness: "unknown",
          projects: [],
          resources: null,
        };
        return stub;
      }),
    );
    const names = yield* peers.names.pipe(Effect.orElseSucceed(() => []));
    const direct = names.flatMap((name) =>
      name.environmentId === local.environmentId || sshIds.has(name.environmentId)
        ? []
        : [
            {
              environmentId: name.environmentId,
              access: "peer_direct" as const,
              presence: enabled ? ("unknown" as const) : ("disabled" as const),
              label: name.label.trim() || name.environmentId,
              os: null,
              arch: null,
              piReadiness: "unknown" as const,
              projects: [],
              resources: null,
            },
          ],
    );
    return {
      hosts: [local, ...sshHosts.flatMap((host) => (host === undefined ? [] : [host])), ...direct],
    };
  });

  return ExecutionHostRegistry.of({ list, resources });
});

export const layer = Layer.effect(ExecutionHostRegistry, make);
