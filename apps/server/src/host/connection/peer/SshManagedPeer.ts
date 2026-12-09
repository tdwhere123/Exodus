import type { DesktopSshEnvironmentTarget } from "@exodus/contracts/host";
import { PeerLinkError } from "@exodus/contracts/host";
import {
  ExecutionHostRequestError,
  type ExecutionHostProfile,
  type SshDiscoveredHost,
  type SshHostConnectInput,
  type SshHostTargetInput,
} from "@exodus/contracts/host/execution-hosts";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as SshAuth from "@exodus/ssh/auth";
import { runSshCommand, stageRemoteExecutable, targetConnectionKey } from "@exodus/ssh/command";
import { discoverSshHosts } from "@exodus/ssh/config";
import { SshLaunchError } from "@exodus/ssh/errors";
import * as SshTunnel from "@exodus/ssh/tunnel";
import * as NetService from "@exodus/shared/Net";
import * as ByteSize from "effect/ByteSize";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";

import packageJson from "../../../../package.json" with { type: "json" };
import * as ServerSettings from "../../settings/serverSettings.ts";
import * as PeerLinks from "./PeerLinks.ts";

const isLaunchError = Schema.is(SshLaunchError);
const isPeerLinkError = Schema.is(PeerLinkError);

interface SshPeerRow {
  readonly connection_key: string;
  readonly alias: string;
  readonly hostname: string;
  readonly username: string | null;
  readonly port: number | null;
  readonly environment_id: string | null;
  readonly enabled: number;
}

export interface SshManagedNode {
  readonly alias: string;
  readonly hostname: string;
  readonly environmentId: string;
  /** `pending` is a local disable whose remote unbind has not finished. */
  readonly cleanup: "ready" | "pending";
}

interface TrustedBuildRecord {
  readonly path: string;
  readonly size: number;
  readonly digest: string;
}

const MAX_TRUSTED_BUILD_BYTES = 256 * 1024 * 1024;

const requestError = (code: ExecutionHostRequestError["code"], message: string) =>
  new ExecutionHostRequestError({ code, message });

const asRequestError = (error: unknown) => {
  if (isLaunchError(error) && error.code === "bootstrap_required") {
    return requestError("bootstrap_required", error.message);
  }
  if (isPeerLinkError(error) && error.reason === "disabled") {
    return requestError("linked_environments_disabled", error.message);
  }
  const message = error instanceof Error ? error.message : "The SSH host could not be reached.";
  return requestError("ssh_failed", message);
};

const withPrompt = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(SshAuth.SshPasswordPrompt.disabledLayer),
    Effect.mapError(asRequestError),
  );

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

const targetOf = (input: {
  readonly alias: string;
  readonly hostname: string;
  readonly username: string | null;
  readonly port: number | null;
}): DesktopSshEnvironmentTarget => ({
  alias: input.alias,
  hostname: input.hostname,
  username: input.username,
  port: input.port,
});

const inputTarget = (input: SshHostTargetInput): DesktopSshEnvironmentTarget =>
  targetOf({
    alias: input.alias,
    hostname: input.alias,
    username: input.username ?? null,
    port: input.port ?? null,
  });

const stubProfile = (environmentId: EnvironmentId, label: string): ExecutionHostProfile => ({
  environmentId,
  access: "ssh_managed",
  presence: "online",
  label,
  os: null,
  arch: null,
  piReadiness: "unknown",
  projects: [],
  resources: null,
});

export class SshManagedPeer extends Context.Service<
  SshManagedPeer,
  {
    readonly discover: () => Effect.Effect<
      { readonly hosts: ReadonlyArray<SshDiscoveredHost> },
      ExecutionHostRequestError
    >;
    readonly test: (
      input: SshHostTargetInput,
    ) => Effect.Effect<{ readonly ok: true }, ExecutionHostRequestError>;
    readonly connect: (
      input: SshHostConnectInput,
    ) => Effect.Effect<ExecutionHostProfile, ExecutionHostRequestError>;
    readonly disconnect: (
      input: SshHostTargetInput,
    ) => Effect.Effect<{ readonly removed: boolean }, ExecutionHostRequestError>;
    readonly listEnabled: () => Effect.Effect<ReadonlyArray<SshManagedNode>>;
    /** Registers a server-chosen file. The RPC never receives that path. */
    readonly registerTrustedBuild: (
      path: string,
    ) => Effect.Effect<
      { readonly id: string; readonly size: number; readonly digest: string },
      ExecutionHostRequestError
    >;
    readonly reconnect: (environmentId: string) => Effect.Effect<void, ExecutionHostRequestError>;
  }
>()("@exodus/server/host/connection/peer/SshManagedPeer") {}

const configuredReleaseBaseUrl = process.env.EXODUS_RELEASE_BASE_URL?.trim() || null;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const manager = yield* SshTunnel.SshEnvironmentManager;
  const peers = yield* PeerLinks.PeerLinks;
  const settings = yield* ServerSettings.ServerSettingsService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const digest = yield* Digest.Digest;
  const fs = yield* FileSystem.FileSystem;
  const http = yield* HttpClient.HttpClient;
  const net = yield* NetService.NetService;
  const path = yield* Path.Path;
  const runLocal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(NetService.NetService, net),
      Effect.provideService(Path.Path, path),
    );

  const linkedEnabled = settings.getSettings.pipe(
    Effect.map((current) => current.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );

  const requireLinked = Effect.gen(function* () {
    if (!(yield* linkedEnabled)) {
      return yield* requestError(
        "linked_environments_disabled",
        "Linked environments is off. Turn it on in Settings before using an SSH host.",
      );
    }
  });

  const readEnabled = sql<SshPeerRow>`
    SELECT connection_key, alias, hostname, username, port, environment_id, enabled
    FROM exodus_ssh_managed_peers
    WHERE enabled = 1
  `.pipe(Effect.orDie);

  const readManaged = sql<SshPeerRow>`
    SELECT connection_key, alias, hostname, username, port, environment_id, enabled
    FROM exodus_ssh_managed_peers
    WHERE environment_id IS NOT NULL
  `.pipe(Effect.orDie);

  const trustedBuilds = new Map<string, TrustedBuildRecord>();

  const readBuildFile = (path: string) =>
    Effect.all(
      {
        info: fs.stat(path),
        bytes: fs.readFile(path),
      },
      { concurrency: 1 },
    ).pipe(
      Effect.mapError(() =>
        requestError("invalid_target", "That build is not a file the server can read."),
      ),
    );

  const registerTrustedBuild = Effect.fn("SshManagedPeer.registerTrustedBuild")(function* (
    path: string,
  ) {
    const { info, bytes } = yield* readBuildFile(path);
    const size = ByteSize.toNumberUnsafe(info.size);
    if (info.type !== "File") {
      return yield* requestError("invalid_target", "A trusted build must be a regular file.");
    }
    if (size <= 0 || size > MAX_TRUSTED_BUILD_BYTES || bytes.byteLength !== size) {
      return yield* requestError("invalid_target", "That build is an unsupported size.");
    }
    const fingerprint = yield* digest.digestHex(Digest.sha256, bytes);
    trustedBuilds.set(fingerprint, { path, size, digest: fingerprint });
    return { id: fingerprint, size, digest: fingerprint };
  });

  const readTrustedBuild = Effect.fn("SshManagedPeer.readTrustedBuild")(function* (id: string) {
    const recorded = trustedBuilds.get(id);
    if (recorded === undefined) {
      return yield* requestError("invalid_target", "That build is not registered on this server.");
    }
    const { info, bytes } = yield* readBuildFile(recorded.path);
    const size = ByteSize.toNumberUnsafe(info.size);
    const fingerprint = yield* digest.digestHex(Digest.sha256, bytes);
    if (
      info.type !== "File" ||
      size !== recorded.size ||
      bytes.byteLength !== recorded.size ||
      fingerprint !== recorded.digest ||
      fingerprint !== id
    ) {
      return yield* requestError(
        "invalid_target",
        "The registered build no longer matches its digest.",
      );
    }
    return bytes;
  });

  const repairLink = Effect.fn("SshManagedPeer.repairLink")(function* (
    target: DesktopSshEnvironmentTarget,
    httpBaseUrl: string,
    environmentId: EnvironmentId | null,
  ) {
    if (environmentId !== null) {
      const stored = yield* peers
        .get(environmentId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (
        Option.isSome(stored) &&
        stored.value.urls.some((url) => originOf(url) === originOf(httpBaseUrl))
      ) {
        return environmentId;
      }
    }
    const paired = yield* withPrompt(
      manager.ensureEnvironment(target, { issuePairingToken: true }),
    );
    if (paired.pairingToken === null) {
      return yield* requestError("ssh_failed", "The remote exodus did not issue a pairing code.");
    }
    const linked = yield* peers
      .link({
        url: paired.httpBaseUrl,
        pairingCode: paired.pairingToken,
        access: "full-access",
        ...(environmentId === null ? {} : { expectedEnvironmentId: environmentId }),
        expectedLabel: target.alias,
      })
      .pipe(Effect.mapError(asRequestError));
    return linked.environmentId;
  });

  const openTunnel = (target: DesktopSshEnvironmentTarget) =>
    withPrompt(manager.ensureEnvironment(target));

  const persist = (
    requested: DesktopSshEnvironmentTarget,
    resolved: DesktopSshEnvironmentTarget,
    environmentId: EnvironmentId,
    now: string,
  ) => {
    const key = targetConnectionKey(requested);
    return sql`
      INSERT INTO exodus_ssh_managed_peers (
        connection_key, alias, hostname, username, port, environment_id, enabled, created_at, updated_at
      ) VALUES (
        ${key}, ${requested.alias}, ${resolved.hostname}, ${resolved.username}, ${requested.port},
        ${environmentId}, 1, ${now}, ${now}
      )
      ON CONFLICT (connection_key) DO UPDATE SET
        hostname = excluded.hostname,
        username = excluded.username,
        port = excluded.port,
        environment_id = excluded.environment_id,
        enabled = 1,
        updated_at = excluded.updated_at
    `.pipe(Effect.orDie);
  };

  const connect = Effect.fn("SshManagedPeer.connect")(function* (input: SshHostConnectInput) {
    yield* requireLinked;
    const target = inputTarget(input);
    if (input.trustedBuildId !== undefined) {
      const bytes = yield* readTrustedBuild(input.trustedBuildId);
      yield* withPrompt(stageRemoteExecutable(target, bytes));
    }
    const bootstrap = yield* openTunnel(target);
    const environmentId = yield* repairLink(bootstrap.target, bootstrap.httpBaseUrl, null);
    yield* persist(
      target,
      bootstrap.target,
      environmentId,
      DateTime.formatIso(yield* DateTime.now),
    );
    return stubProfile(environmentId, input.alias);
  });

  const reconnect = Effect.fn("SshManagedPeer.reconnect")(function* (environmentId: string) {
    yield* requireLinked;
    const [row] = yield* sql<SshPeerRow>`
      SELECT connection_key, alias, hostname, username, port, environment_id, enabled
      FROM exodus_ssh_managed_peers
      WHERE environment_id = ${environmentId} AND enabled = 1
    `.pipe(Effect.orDie);
    if (row === undefined) {
      return yield* requestError("not_found", "That SSH host is not connected.");
    }
    const target = targetOf(row);
    const bootstrap = yield* openTunnel(target);
    yield* repairLink(bootstrap.target, bootstrap.httpBaseUrl, EnvironmentId.make(environmentId));
  });

  const startEnabled = Effect.gen(function* () {
    if (!(yield* linkedEnabled)) return;
    const rows = yield* readEnabled;
    yield* Effect.forEach(
      rows,
      (row) =>
        row.environment_id === null
          ? Effect.void
          : reconnect(row.environment_id).pipe(Effect.ignore),
      { concurrency: 1 },
    );
  });

  const stopAll = Effect.gen(function* () {
    const rows = yield* readEnabled;
    yield* Effect.forEach(
      rows,
      (row) => withPrompt(manager.disconnectEnvironment(targetOf(row))).pipe(Effect.ignore),
      { concurrency: 1 },
    );
    yield* manager.closeAllTunnels;
  });

  yield* startEnabled.pipe(Effect.ignore, Effect.forkScoped);
  const changes = yield* settings.subscribeChanges;
  let enabled = yield* linkedEnabled;
  yield* changes.pipe(
    Stream.runForEach((next) =>
      Effect.gen(function* () {
        if (next.linkedEnvironmentsEnabled === enabled) return;
        enabled = next.linkedEnvironmentsEnabled;
        if (!enabled) {
          yield* stopAll.pipe(Effect.ignore);
          return;
        }
        yield* startEnabled.pipe(Effect.ignore);
      }),
    ),
    Effect.ignore,
    Effect.forkScoped,
  );

  return SshManagedPeer.of({
    discover: Effect.fn("SshManagedPeer.discover")(function* () {
      const hosts = yield* runLocal(discoverSshHosts({}).pipe(Effect.mapError(asRequestError)));
      return {
        hosts: hosts.flatMap((host) =>
          host.alias.trim().length === 0 || host.hostname.trim().length === 0
            ? []
            : [
                {
                  alias: host.alias.trim(),
                  hostname: host.hostname.trim(),
                  username: host.username,
                  port: host.port,
                  source: host.source,
                },
              ],
        ),
      };
    }),
    test: Effect.fn("SshManagedPeer.test")(function* (input) {
      yield* requireLinked;
      yield* runLocal(
        withPrompt(
          runSshCommand(inputTarget(input), {
            remoteCommandArgs: ["true"],
            batchMode: "yes",
            timeoutMs: 15_000,
          }),
        ),
      );
      return { ok: true as const };
    }),
    connect: Effect.fn("SshManagedPeer.connect")(function* (input: SshHostConnectInput) {
      return yield* runLocal(connect(input));
    }),
    disconnect: Effect.fn("SshManagedPeer.disconnect")(function* (input) {
      return yield* runLocal(
        Effect.gen(function* () {
          yield* requireLinked;
          const rows = yield* sql<SshPeerRow>`
        SELECT connection_key, alias, hostname, username, port, environment_id, enabled
        FROM exodus_ssh_managed_peers
        WHERE alias = ${input.alias}
      `.pipe(Effect.orDie);
          const row = rows.find(
            (candidate) =>
              candidate.environment_id !== null &&
              (input.username === undefined || candidate.username === input.username) &&
              (input.port === undefined || candidate.port === input.port),
          );
          if (row === undefined || row.environment_id === null) {
            return yield* requestError("not_found", "That SSH host is not connected.");
          }
          const disabledAt = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
        UPDATE exodus_ssh_managed_peers
        SET enabled = 0, updated_at = ${disabledAt}
        WHERE connection_key = ${row.connection_key}
      `.pipe(Effect.orDie);
          const unlinked = yield* peers
            .unlink(EnvironmentId.make(row.environment_id))
            .pipe(
              Effect.catch((error) =>
                isPeerLinkError(error) && error.reason === "unknown_link"
                  ? Effect.succeed({ removed: false, endedThere: true })
                  : Effect.fail(asRequestError(error)),
              ),
            );
          // Local disable already happened. A deleted link whose peer did not end the
          // session stays pending until a later disconnect confirms it.
          if (unlinked.removed && !unlinked.endedThere) {
            return yield* requestError(
              "ssh_failed",
              "The SSH host is disabled here, but the remote session has not ended. Disconnect again to finish revoking it.",
            );
          }
          yield* withPrompt(manager.disconnectEnvironment(targetOf(row)));
          const closedAt = DateTime.formatIso(yield* DateTime.now);
          yield* sql`
        UPDATE exodus_ssh_managed_peers
        SET enabled = 0, environment_id = NULL, updated_at = ${closedAt}
        WHERE connection_key = ${row.connection_key}
      `.pipe(Effect.orDie);
          return { removed: true };
        }),
      );
    }),
    listEnabled: Effect.fn("SshManagedPeer.listEnabled")(() =>
      runLocal(
        readManaged.pipe(
          Effect.map((rows) =>
            rows.flatMap((row) =>
              row.environment_id === null
                ? []
                : [
                    {
                      alias: row.alias,
                      hostname: row.hostname,
                      environmentId: row.environment_id,
                      cleanup: row.enabled === 1 ? ("ready" as const) : ("pending" as const),
                    },
                  ],
            ),
          ),
        ),
      ),
    ),
    registerTrustedBuild: Effect.fn("SshManagedPeer.registerTrustedBuild")(function* (path) {
      return yield* registerTrustedBuild(path);
    }),
    reconnect: Effect.fn("SshManagedPeer.reconnect")(function* (environmentId: string) {
      return yield* runLocal(reconnect(environmentId));
    }),
  });
});

const resolveCliRunner = Effect.succeed({
  archiveVersion: packageJson.version,
  releaseBaseUrl: configuredReleaseBaseUrl,
  pushedExecutable: true,
});

export const layerWithoutManager = Layer.effect(SshManagedPeer, make);

export const layer = layerWithoutManager.pipe(
  Layer.provide(SshTunnel.SshEnvironmentManager.layer({ resolveCliRunner })),
);
