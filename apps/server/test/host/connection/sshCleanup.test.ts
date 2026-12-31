import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  PeerLinkError,
  type ExecutionEnvironmentDescriptor,
  type HostResourcesSnapshot,
} from "@exodus/contracts/host";
import { SshHostConnectInput } from "@exodus/contracts/host/execution-hosts";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import { PUSHED_EXECUTABLE_REMOTE_COMMAND, targetConnectionKey } from "@exodus/ssh/command";
import * as SshTunnel from "@exodus/ssh/tunnel";
import * as NetService from "@exodus/shared/Net";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";

import {
  layerSqliteMigrator,
  runMigrations,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import * as ExecutionHostRegistry from "../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import { PhysicalResourceAdmission } from "../../../src/host/admission/resourceAdmission.ts";
import { layerTestAdmission } from "../admission/resourceAdmission.testkit.ts";
import * as PeerLinks from "../../../src/host/connection/peer/PeerLinks.ts";
import * as SshManagedPeer from "../../../src/host/connection/peer/SshManagedPeer.ts";
import * as HostResources from "../../../src/host/perception/telemetry/HostResources.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { ServerEnvironment } from "../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";

const decodeUnknownSyncSshHostConnectInput = Schema.decodeUnknownSync(SshHostConnectInput);
const decodeSyncSshHostConnectInput = Schema.decodeSync(SshHostConnectInput);

const localId = EnvironmentId.make("env_controller");
const remoteId = EnvironmentId.make("env_remote_ssh");
const linkedAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const target = {
  alias: "box",
  hostname: "box.example",
  username: null,
  port: null,
} as const;

const snapshot: HostResourcesSnapshot = {
  epoch: "test",
  revision: 1,
  sampledAt: 1_000,
  freshness: { status: "fresh", maxStalenessMs: 30_000 },
  measurementScope: {
    containment: "host_only",
    cgroupPath: null,
    memoryDomain: "host_mem_available",
  },
  provenance: {
    cpuUtilization: "unknown",
    cpuCount: "os_sysinfo",
    availableMemoryBytes: "os_sysinfo",
    totalMemoryBytes: "os_sysinfo",
    cgroupHeadroom: "unknown",
  },
  cpuUtilization: null,
  cpuCount: 1,
  availableMemoryBytes: 1_000,
  totalMemoryBytes: 2_000,
};

const migratedSql = Layer.effect(
  SqlClient.SqlClient,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations();
    return sql;
  }),
).pipe(Layer.provide(Sqlite.layerMemory), Layer.provide(layerSqliteMigrator));

const managerLayer = Layer.succeed(
  SshTunnel.SshEnvironmentManager,
  SshTunnel.SshEnvironmentManager.of({
    ensureEnvironment: () =>
      Effect.succeed({
        target,
        httpBaseUrl: "http://127.0.0.1:9",
        wsBaseUrl: "ws://127.0.0.1:9",
        pairingToken: null,
      }),
    disconnectEnvironment: () => Effect.void,
    closeAllTunnels: Effect.void,
  }),
);

const remoteProfile = {
  environmentId: remoteId,
  access: "local",
  presence: "online",
  label: "box",
  os: "linux",
  arch: "x64",
  piReadiness: "ready",
  projects: [],
  resources: null,
};

const profileClient = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(remoteProfile))),
);

const layer = (
  unlink: {
    attempts: number;
    linked: boolean;
    /** When false, every unlink deletes locally and leaves the remote session open. */
    confirmRemote: boolean;
  },
  settings: NonNullable<Parameters<typeof ServerSettings.layerTest>[0]> = {},
) => {
  const peersLayer = Layer.succeed(
    PeerLinks.PeerLinks,
    PeerLinks.PeerLinks.of({
      enabled: Effect.succeed(true),
      link: () => Effect.die("link is unused"),
      linkUnlessLinked: () => Effect.die("linkUnlessLinked is unused"),
      list: Effect.die("list is unused"),
      names: Effect.sync(() => (unlink.linked ? [{ environmentId: remoteId, label: "box" }] : [])),
      get: () =>
        Effect.succeedSome({
          environmentId: remoteId,
          label: "box",
          urls: ["http://127.0.0.1:9"],
          access: "full-access" as const,
          linkedAt,
          expiresAt: linkedAt,
          lastReachedAt: null,
          lastError: null,
        }),
      unlink: () =>
        Effect.gen(function* () {
          unlink.attempts += 1;
          if (!unlink.confirmRemote) {
            unlink.linked = false;
            return { removed: true, endedThere: false };
          }
          if (unlink.attempts === 1) {
            return yield* new PeerLinkError({
              reason: "unreachable",
              message: "The peer did not end the link.",
            });
          }
          unlink.linked = false;
          return { removed: true, endedThere: true };
        }),
      resolve: () =>
        Effect.succeed({
          link: {
            environmentId: remoteId,
            label: "box",
            urls: ["http://127.0.0.1:9"],
            access: "full-access" as const,
            linkedAt,
            expiresAt: linkedAt,
            lastReachedAt: null,
            lastError: null,
          },
          url: "http://127.0.0.1:9",
          token: "token",
          capabilities: { repositoryIdentity: false },
        }),
      recordOutcome: () => Effect.void,
      recordExpiry: () => Effect.void,
    }),
  );
  return ExecutionHostRegistry.layer.pipe(
    Layer.provideMerge(SshManagedPeer.layerWithoutManager),
    Layer.provide(managerLayer),
    Layer.provide(peersLayer),
    Layer.provide(ServerSettings.layerTest({ ...settings, linkedEnvironmentsEnabled: true })),
    Layer.provide(
      Layer.succeed(ServerEnvironment, {
        getEnvironmentId: Effect.succeed(localId),
        getDescriptor: Effect.succeed({
          environmentId: localId,
          label: "controller",
          platform: { os: "linux", arch: "x64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: false },
        } satisfies ExecutionEnvironmentDescriptor),
      }),
    ),
    Layer.provide(
      Layer.succeed(HostResources.HostResources, {
        read: Effect.succeed(snapshot),
      }),
    ),
    Layer.provideMerge(migratedSql),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, profileClient)),
    Layer.provide(NetService.layer),
    Layer.provide(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
};

const pi = ProviderInstanceId.make("pi");

it.effect(
  "reads local multi-slot capacity from the live reservation snapshot without retaining a cached count",
  () =>
    Effect.gen(function* () {
      const registry = yield* ExecutionHostRegistry.ExecutionHostRegistry;
      const broker = yield* PhysicalResourceAdmission;
      assert.equal((yield* registry.resources("local")).resources?.heavyAdmissionFreeSlots, 4);
      const request = {
        cwd: "",
        workload: { kind: "script" },
        action: "reserve",
        runId: "profile",
        sessionId: "profile",
        operationId: "profile",
      } as const;
      const permit = yield* broker.handle(request);
      assert.equal(permit.status, 200);
      assert.equal((yield* registry.resources("local")).resources?.heavyAdmissionFreeSlots, 3);
      yield* broker.handle({
        ...request,
        action: "finish",
        epoch: permit.epoch,
        operationId: permit.operationId!,
      });
      assert.equal((yield* registry.resources("local")).resources?.heavyAdmissionFreeSlots, 4);
    }).pipe(
      Effect.provide(
        layer({ attempts: 0, linked: false, confirmRemote: false }).pipe(
          Layer.provideMerge(
            layerTestAdmission({
              heavyMemoryEstimateBytes: 1024 ** 3,
              linuxOperationLimitBytes: 1024 ** 3,
              safetyWatermarkBytes: 2 * 1024 ** 3,
              maxConcurrentHeavy: 4,
              maxQueue: 1,
            }),
          ),
        ),
      ),
    ),
);
const extra = ProviderInstanceId.make("extra");
const project = ProjectId.make("project-readiness");
const piDriver = ProviderDriverKind.make("pi");
const otherDriver = ProviderDriverKind.make("other");
const projectEnables = (id: typeof pi) => ({
  [project]: { providerInstances: { [id]: { enabled: true } } },
});

const readinessCases = [
  ["implicit default Pi", {}, "unknown"],
  [
    "enabled Pi without transport proof",
    { providerInstances: { [pi]: { driver: piDriver, enabled: true } } },
    "unknown",
  ],
  [
    "unrelated saved driver with implicit Pi",
    { providerInstances: { [extra]: { driver: otherDriver } } },
    "unknown",
  ],
  [
    "non-Pi shadows the default",
    { providerInstances: { [pi]: { driver: otherDriver } } },
    "unconfigured",
  ],
  [
    "explicitly disabled Pi",
    { providerInstances: { [pi]: { driver: piDriver, enabled: false } } },
    "unconfigured",
  ],
  [
    "nested disabled Pi",
    { providerInstances: { [pi]: { driver: piDriver, config: { enabled: false } } } },
    "unconfigured",
  ],
  [
    "enabled custom Pi",
    {
      providerInstances: {
        [pi]: { driver: piDriver, enabled: false },
        [extra]: { driver: piDriver },
      },
    },
    "unknown",
  ],
  [
    "project-only Pi",
    {
      providerInstances: { [pi]: { driver: piDriver, enabled: false } },
      projectSettingsOverrides: projectEnables(pi),
    },
    "unknown",
  ],
  [
    "override cannot materialize a missing driver",
    {
      providerInstances: { [pi]: { driver: piDriver, enabled: false } },
      projectSettingsOverrides: projectEnables(extra),
    },
    "unconfigured",
  ],
] as const satisfies ReadonlyArray<
  readonly [
    string,
    NonNullable<Parameters<typeof ServerSettings.layerTest>[0]>,
    "unconfigured" | "unknown",
  ]
>;

it.effect.each(readinessCases.map(([name, config, expected]) => ({ name, config, expected })))(
  "reports local Pi availability without treating configuration as runtime proof: $name",
  ({ config, expected }) =>
    Effect.gen(function* () {
      const registry = yield* ExecutionHostRegistry.ExecutionHostRegistry;
      const profile = yield* registry.resources("local");
      assert.equal(profile.piReadiness, expected);
      assert.equal(profile.presence, "online");
    }).pipe(Effect.provide(layer({ attempts: 0, linked: false, confirmRemote: false }, config))),
);

it.effect("keeps a failed SSH unbind retryable and out of peer_direct", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ssh = yield* SshManagedPeer.SshManagedPeer;
    const registry = yield* ExecutionHostRegistry.ExecutionHostRegistry;
    yield* Effect.yieldNow;
    yield* sql`
      INSERT INTO exodus_ssh_managed_peers (
        connection_key, alias, hostname, username, port, environment_id, enabled, created_at, updated_at
      ) VALUES (
        ${targetConnectionKey(target)}, ${target.alias}, ${target.hostname}, ${null}, ${null},
        ${remoteId}, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;

    const failed = yield* ssh.disconnect({ alias: "box" }).pipe(Effect.flip);
    assert.equal(failed.code, "ssh_failed");
    const [pending] = yield* sql<{
      readonly enabled: number;
      readonly environment_id: string | null;
    }>`
      SELECT enabled, environment_id FROM exodus_ssh_managed_peers
      WHERE connection_key = ${targetConnectionKey(target)}
    `;
    assert.equal(pending?.enabled, 0);
    assert.equal(pending?.environment_id, remoteId);

    const listed = yield* registry.list();
    const remote = listed.hosts.filter((host) => host.environmentId === remoteId);
    assert.equal(remote.length, 1);
    assert.equal(remote[0]?.access, "ssh_managed");
    assert.equal(remote[0]?.presence, "disabled");
    assert.isFalse(listed.hosts.some((host) => host.access === "peer_direct"));
    const again = yield* registry.resources(remoteId);
    assert.equal(again.access, "ssh_managed");
    assert.equal(again.presence, "disabled");

    assert.deepEqual(yield* ssh.disconnect({ alias: "box" }), { removed: true });
    const [closed] = yield* sql<{ readonly environment_id: string | null }>`
      SELECT environment_id FROM exodus_ssh_managed_peers
      WHERE connection_key = ${targetConnectionKey(target)}
    `;
    assert.equal(closed?.environment_id, null);
    const after = yield* registry.list();
    assert.isFalse(after.hosts.some((host) => host.environmentId === remoteId));
    assert.isFalse(after.hosts.some((host) => host.access === "peer_direct"));
  }).pipe(Effect.provide(layer({ attempts: 0, linked: true, confirmRemote: true }))),
);

it.effect("drops a warmed host profile as soon as disconnect fails", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ssh = yield* SshManagedPeer.SshManagedPeer;
    const registry = yield* ExecutionHostRegistry.ExecutionHostRegistry;
    yield* Effect.yieldNow;
    yield* sql`
      INSERT INTO exodus_ssh_managed_peers (
        connection_key, alias, hostname, username, port, environment_id, enabled, created_at, updated_at
      ) VALUES (
        ${targetConnectionKey(target)}, ${target.alias}, ${target.hostname}, ${null}, ${null},
        ${remoteId}, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;
    const warmed = yield* registry.resources(remoteId);
    assert.equal(warmed.presence, "online");
    assert.equal(warmed.access, "ssh_managed");
    assert.equal(warmed.piReadiness, "ready");

    const failed = yield* ssh.disconnect({ alias: "box" }).pipe(Effect.flip);
    assert.equal(failed.code, "ssh_failed");
    const listed = yield* registry.list();
    const remote = listed.hosts.find((host) => host.environmentId === remoteId);
    assert.equal(remote?.access, "ssh_managed");
    assert.equal(remote?.presence, "disabled");
    const detail = yield* registry.resources(remoteId);
    assert.equal(detail.presence, "disabled");
    assert.equal(detail.access, "ssh_managed");

    assert.deepEqual(yield* ssh.disconnect({ alias: "box" }), { removed: true });
    const missing = yield* registry.resources(remoteId).pipe(Effect.flip);
    assert.equal(missing.code, "not_found");
  }).pipe(Effect.provide(layer({ attempts: 0, linked: true, confirmRemote: true }))),
);

const unconfirmed = { attempts: 0, linked: true, confirmRemote: false };

it.effect("keeps a pending revoke when the peer link is deleted but not ended there", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ssh = yield* SshManagedPeer.SshManagedPeer;
    const registry = yield* ExecutionHostRegistry.ExecutionHostRegistry;
    yield* Effect.yieldNow;
    yield* sql`
      INSERT INTO exodus_ssh_managed_peers (
        connection_key, alias, hostname, username, port, environment_id, enabled, created_at, updated_at
      ) VALUES (
        ${targetConnectionKey(target)}, ${target.alias}, ${target.hostname}, ${null}, ${null},
        ${remoteId}, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
      )
    `;

    const first = yield* ssh.disconnect({ alias: "box" }).pipe(Effect.flip);
    assert.equal(first.code, "ssh_failed");
    const second = yield* ssh.disconnect({ alias: "box" }).pipe(Effect.flip);
    assert.equal(second.code, "ssh_failed");
    assert.equal(unconfirmed.attempts, 2);
    const [pending] = yield* sql<{
      readonly enabled: number;
      readonly environment_id: string | null;
    }>`
      SELECT enabled, environment_id FROM exodus_ssh_managed_peers
      WHERE connection_key = ${targetConnectionKey(target)}
    `;
    assert.equal(pending?.enabled, 0);
    assert.equal(pending?.environment_id, remoteId);
    const listed = yield* registry.list();
    const remote = listed.hosts.filter((host) => host.environmentId === remoteId);
    assert.equal(remote.length, 1);
    assert.equal(remote[0]?.access, "ssh_managed");
    assert.equal(remote[0]?.presence, "disabled");
    assert.isFalse(listed.hosts.some((host) => host.access === "peer_direct"));
  }).pipe(Effect.provide(layer(unconfirmed))),
);

it.effect("checks a registered build before copying it to the remote", () =>
  Effect.gen(function* () {
    const ssh = yield* SshManagedPeer.SshManagedPeer;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "ssh-trusted-build-" });
    const file = path.join(root, "t3");
    const directory = path.join(root, "dir");
    yield* fs.makeDirectory(directory);
    yield* fs.writeFileString(file, "#!/bin/sh\necho ok\n");
    const registered = yield* ssh.registerTrustedBuild(file);
    assert.match(registered.id, /^[a-f0-9]{64}$/);
    yield* fs.writeFileString(file, "tampered\n");
    const rejected = yield* ssh
      .connect({ alias: "box", trustedBuildId: registered.id })
      .pipe(Effect.flip);
    assert.equal(rejected.code, "invalid_target");
    const directoryRejected = yield* ssh.registerTrustedBuild(directory).pipe(Effect.flip);
    assert.equal(directoryRejected.code, "invalid_target");
    assert.equal(
      PUSHED_EXECUTABLE_REMOTE_COMMAND,
      'mkdir -p "$HOME/.exodus-release/runtime/pushed" && base64 -d > "$HOME/.exodus-release/runtime/pushed/exodus" && chmod 755 "$HOME/.exodus-release/runtime/pushed/exodus"',
    );
  }).pipe(Effect.provide(layer({ attempts: 0, linked: true, confirmRemote: true })), Effect.scoped),
);

it("rejects a path where a trusted build id belongs", () => {
  const stripped = decodeUnknownSyncSshHostConnectInput({
    alias: "box",
    localExecutablePath: "/tmp/not-a-build",
  });
  assert.equal(stripped.trustedBuildId, undefined);
  assert.isFalse(Object.hasOwn(stripped, "localExecutablePath"));
  assert.throws(() =>
    decodeSyncSshHostConnectInput({
      alias: "box",
      trustedBuildId: "/tmp/exodus",
    }),
  );
});
