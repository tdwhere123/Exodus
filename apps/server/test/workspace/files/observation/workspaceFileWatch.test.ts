import * as NodeModule from "node:module";
import { vi } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@exodus/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import { ObservationInstant, type ObservationSubscription } from "@exodus/contracts/observation";
import {
  ObservationSubscriptionId,
  PositiveInt,
  ProjectId,
  type ObservationSubscriptionId as SubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { ObservationChangeFeed } from "@exodus/observation-core/feed";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as Digest from "effect/crypto/Digest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { waitForExodusCommit } from "../../../testkit/execution/waitForExodusCommit.testkit.ts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ObservationFactSinkLive from "../../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../../src/observation/feed/ObservationFeedLive.ts";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as KnownWorkspaces from "../../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import {
  WorkspaceFileSubscriptionConfig,
  buildWorkspaceFileBatch,
  isDeniedWatchRoot,
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
  type WorkspaceFileSubscriptionConfig as FileConfig,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import {
  makeWorkspaceFileWatcher,
  type WorkspaceFileWatchOptions,
} from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";

const {
  start: startWorkspaceFileWatch,
  stop: stopWorkspaceFileWatch,
  handleCount: workspaceFileWatchHandleCount,
} = makeWorkspaceFileWatcher();

const observationReads = {
  readBaselineState: ObservationFeedLive.readObservationLedgerBaselineState,
  readCursor: ObservationFeedLive.readObservationLedgerCursor,
  readSubscription: readSubscriptionInTx,
};

const at = ObservationInstant.make("2026-12-05T07:00:00.000Z");
const decodeFileConfig = Schema.decodeOption(WorkspaceFileSubscriptionConfig);

const fileLedger = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const failInitialFactCommits = Layer.effect(
  ObservationFactSink,
  Effect.gen(function* () {
    const inner = yield* ObservationFactSink;
    let failuresRemaining = 2;
    return ObservationFactSink.of({
      commit: (batch, version) => {
        if (failuresRemaining > 0 && batch.facts.length > 0) {
          failuresRemaining -= 1;
          return Effect.fail({
            _tag: "cursor_version_conflict",
            subscriptionId: batch.subscriptionId,
            expectedCursorVersion: version,
            actualCursorVersion: version,
          });
        }
        return inner.commit(batch, version);
      },
    });
  }),
);

const flakyFileLedger = Layer.merge(
  failInitialFactCommits.pipe(Layer.provide(ObservationFactSinkLive.layer)),
  ObservationFeedLive.layer,
).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

interface FileFact {
  readonly kind: string;
  readonly relativePath: string;
  readonly fromPath?: string;
  readonly origin: string;
  readonly byteSize: number;
}

const readFacts = (id: SubscriptionId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ payload: string }>`
      SELECT payload_json AS payload FROM exodus_observation_events
      WHERE subscription_id = ${id} AND is_baseline = 0
      ORDER BY rowid
    `;
    return rows.map((row) => JSON.parse(row.payload) as FileFact);
  });

const readGap = (id: SubscriptionId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ gapReason: string | null }>`
      SELECT gap_reason AS gapReason FROM exodus_observation_cursors
      WHERE subscription_id = ${id}
    `;
    return row?.gapReason ?? null;
  });

const readOrigins = (id: SubscriptionId) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ state: string }>`
      SELECT state_json AS state FROM exodus_observation_entities
      WHERE subscription_id = ${id}
    `;
    return rows.map(
      (row) => JSON.parse(row.state) as { relativePath: string; origin: string; present: boolean },
    );
  });

const waitFor = <A, E, R>(read: Effect.Effect<A, E, R>, ready: (value: A) => boolean) =>
  waitForExodusCommit(read, ready, "8 seconds");

const makeRoot = Effect.fn("WorkspaceFileWatchTest.makeRoot")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectory({ prefix: "exodus-files-" }));
});

const rootWriter = (root: string) =>
  WorkspaceFileSystem.layer.pipe(
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    Layer.provide(
      ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "exodus-files-writer-" }),
    ),
    Layer.provide(
      Layer.succeed(KnownWorkspaces.KnownWorkspaces, {
        contains: (realPath) => Effect.succeed(realPath === root),
        assertContains: (cwd) =>
          cwd === root
            ? Effect.void
            : Effect.fail(new KnownWorkspaces.UnknownWorkspaceError({ cwd })),
      }),
    ),
  );

const seed = Effect.fn("WorkspaceFileWatchTest.seed")(function* (
  root: string,
  config: FileConfig,
  id: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const projectId = config.projectId ?? ProjectId.make(`project-${id}`);
  yield* sql`
    INSERT INTO exodus_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at
    ) VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})
  `;
  const stored = { ...config, projectId };
  return yield* createSubscriptionInTx({
    subscriptionId: ObservationSubscriptionId.make(id),
    sourceKind: workspaceFileSourceDefinition.kind,
    targetKey: workspaceFileTargetKey(stored),
    credentialScopeKey: "host-local",
    filterDigest: workspaceFileFilterDigest(stored),
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    createdAt: at,
    updatedAt: at,
  });
});

const removeRoot = (root: string) =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fs) => fs.remove(root, { recursive: true, force: true })),
    Effect.orDie,
  );

const watch = <A, E, R, PrepError>(
  id: string,
  config: FileConfig,
  options: WorkspaceFileWatchOptions | undefined,
  prepare: (
    root: string,
    fs: FileSystem.FileSystem,
    path: Path.Path,
  ) => Effect.Effect<void, PrepError>,
  body: (input: {
    readonly root: string;
    readonly subscription: ObservationSubscription;
    readonly fs: FileSystem.FileSystem;
    readonly path: Path.Path;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const root = yield* makeRoot();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const subscriptionId = ObservationSubscriptionId.make(id);
    yield* Effect.addFinalizer(() =>
      stopWorkspaceFileWatch(subscriptionId).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
    );
    yield* prepare(root, fs, path);
    const before = workspaceFileWatchHandleCount();
    const subscription = yield* seed(root, config, id);
    yield* startWorkspaceFileWatch(subscription, observationReads, options);
    yield* body({ root, subscription, fs, path });
    yield* stopWorkspaceFileWatch(subscription.subscriptionId);
    expect(workspaceFileWatchHandleCount()).toBe(before);
  });

// Hold startup just before the native mount; let callers specify deterministic start/stop ordering.
const pauseStartup = Effect.fn("WorkspaceFileWatchTest.pauseStartup")(function* (id: string) {
  const root = yield* makeRoot();
  const sub = yield* seed(root, { debounceMs: 80, respectGitignore: false }, id);
  const before = workspaceFileWatchHandleCount();
  yield* Effect.addFinalizer(() =>
    stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
  );
  const entered = yield* Deferred.make<void>();
  const proceed = yield* Deferred.make<void>();
  const starting = yield* startWorkspaceFileWatch(sub, {
    ...observationReads,
    readBaselineState: (subscriptionId) =>
      Deferred.succeed(entered, undefined).pipe(
        Effect.andThen(Deferred.await(proceed)),
        Effect.andThen(observationReads.readBaselineState(subscriptionId)),
      ),
  }).pipe(Effect.forkChild({ startImmediately: true }));
  yield* Deferred.await(entered);
  return { start: startWorkspaceFileWatch(sub, observationReads), sub, proceed, starting, before };
});

describe("workspace file observation", { concurrent: false }, () => {
  it.live("keeps a native edit during the restart scan separate from offline differences", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const sub = yield* seed(root, { debounceMs: 50, respectGitignore: false }, "files-handoff");
      const id = sub.subscriptionId;
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
      );
      yield* startWorkspaceFileWatch(sub, observationReads);
      yield* stopWorkspaceFileWatch(id);
      yield* fs.writeFileString(path.join(root, "offline.txt"), "before mount");
      const nodeFs = NodeModule.createRequire(import.meta.url)(
        "node:fs",
      ) as typeof import("node:fs");
      const original = nodeFs.watch;
      const mounts = vi.spyOn(nodeFs, "watch").mockImplementationOnce((...args) => {
        const listener = Reflect.apply(original, nodeFs, args);
        // Deliver the native invalidation before the inventory reads this same path.
        nodeFs.writeFileSync(path.join(root, "online.txt"), "after mount");
        listener.emit("change", "change", "online.txt");
        return listener;
      });
      NodeModule.syncBuiltinESMExports();
      try {
        yield* startWorkspaceFileWatch(sub, observationReads);
      } finally {
        mounts.mockRestore();
        NodeModule.syncBuiltinESMExports();
      }
      yield* waitFor(readFacts(id), (rows) => rows.length >= 2);
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT json_extract(payload_json, '$.relativePath') AS path,
        json_extract(fact_details_json, '$.automationTiming.offlineBatch') IS NOT NULL AS offline
        FROM exodus_observation_events WHERE subscription_id=${id} AND is_baseline=0 ORDER BY rowid`,
      ).toEqual([
        { path: "offline.txt", offline: 1 },
        { path: "online.txt", offline: 0 },
      ]);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live(
    "records a history gap for a nameless Node watch event without inventing a file fact",
    () =>
      Effect.gen(function* () {
        const require = NodeModule.createRequire(import.meta.url);
        const nodeFs = require("node:fs") as typeof import("node:fs");
        const mounts = vi.spyOn(nodeFs, "watch");
        NodeModule.syncBuiltinESMExports();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            mounts.mockRestore();
            NodeModule.syncBuiltinESMExports();
          }),
        );

        yield* watch(
          "files-nameless-node-signal",
          { debounceMs: 50, respectGitignore: false },
          undefined,
          () => Effect.void,
          ({ root, fs, path, subscription }) =>
            Effect.gen(function* () {
              const id = subscription.subscriptionId;
              const mount =
                mounts.mock.results[mounts.mock.calls.findIndex(([dir]) => dir === root)];
              if (mount?.type !== "return") throw new Error("Node watcher did not mount");
              expect(yield* readGap(id)).toBeNull();
              // Node permits a missing filename; ordinary Linux writes do not reliably produce one.
              mount.value.emit("change", "change", null);
              yield* fs.writeFileString(path.join(root, "named.txt"), "positive control");
              const facts = yield* waitFor(readFacts(id), (rows) =>
                rows.some((row) => row.relativePath === "named.txt"),
              );
              expect(yield* readGap(id)).toBe("file watcher overflow");
              expect([...new Set(facts.map((fact) => fact.relativePath))]).toEqual(["named.txt"]);
            }),
        );
      }).pipe(Effect.provide(fileLedger)),
  );

  it.effect("declares a host-local push source and refuses an unbound config", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      expect(workspaceFileSourceDefinition.kind).toBe("builtin.workspace-files");
      expect(workspaceFileSourceDefinition.trustTier).toBe("host_local");
      expect([...workspaceFileSourceDefinition.supportedCoverageModes]).toEqual([
        "push_stream",
        "latest_snapshot",
      ]);
      expect(decodeFileConfig({})._tag).toBe("None");
      expect(decodeFileConfig({ debounceMs: 10 })._tag).toBe("None");
      const home = yield* HostProcess.HomeDirectory;
      const separator = path.sep;
      for (const name of [".ssh", ".exodus", ".exodus-release"]) {
        expect(isDeniedWatchRoot(path.join(home, name), home, separator)).toBe(true);
        expect(isDeniedWatchRoot(path.join(home, name, "userdata"), home, separator)).toBe(true);
      }
      expect(isDeniedWatchRoot(path.join(home, ".exodus-release-notes"), home, separator)).toBe(
        false,
      );
      expect(isDeniedWatchRoot(path.join(home, ".t3", "agents"), home, separator)).toBe(true);
      expect(isDeniedWatchRoot(path.join(home, "work"), home, separator)).toBe(false);
      expect(workspaceFileWatchHandleCount()).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("a nested ignore file applies below its directory, not to the directory itself", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sub = yield* seed(root, { debounceMs: 50, respectGitignore: true }, "nested-rules");
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      const write = (name: string, text: string) => fs.writeFileString(path.join(root, name), text);
      yield* fs.makeDirectory(path.join(root, "cache"));
      yield* fs.makeDirectory(path.join(root, "notes"));
      yield* write(".gitignore", "cache/\n*.scratch");
      yield* write("cache/.gitignore", "!*");
      yield* write("cache/draft.txt", "sample");
      yield* write("notes/.gitignore", "!keep.scratch");
      yield* write("notes/keep.scratch", "sample");
      yield* write("notes/other.scratch", "sample");
      yield* write("ordinary.txt", "sample");
      yield* startWorkspaceFileWatch(sub, observationReads);
      const names = (yield* readOrigins(sub.subscriptionId))
        .filter((row) => row.present)
        .map((row) => row.relativePath)
        .sort();
      expect(names).toEqual([
        ".gitignore",
        "notes/.gitignore",
        "notes/keep.scratch",
        "ordinary.txt",
      ]);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live.each(["alone", "with active peer"] as const)(
    "reconciles a persistent file created before native mount (%s)",
    (mode) =>
      Effect.gen(function* () {
        const root = yield* makeRoot();
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = { debounceMs: 80, respectGitignore: false };
        const sub = yield* seed(root, config, "startup-window");
        const peer =
          mode === "with active peer" ? yield* seed(root, config, "startup-peer") : undefined;
        yield* Effect.addFinalizer(() =>
          stopWorkspaceFileWatch(sub.subscriptionId).pipe(
            Effect.andThen(peer ? stopWorkspaceFileWatch(peer.subscriptionId) : Effect.void),
            Effect.andThen(removeRoot(root)),
          ),
        );
        yield* startWorkspaceFileWatch(sub, observationReads);
        expect(
          (yield* observationReads.readBaselineState(sub.subscriptionId)).hasCompleteBaseline,
        ).toBe(true);
        yield* stopWorkspaceFileWatch(sub.subscriptionId);
        if (peer) yield* startWorkspaceFileWatch(peer, observationReads);
        const entered = yield* Deferred.make<void>();
        const resume = yield* Deferred.make<void>();
        const restarting = yield* startWorkspaceFileWatch(sub, {
          ...observationReads,
          readBaselineState: (id) =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.andThen(observationReads.readBaselineState(id)),
            ),
        }).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(entered);
        yield* fs.writeFileString(path.join(root, "startup-only.txt"), "one persistent write");
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.join(restarting);
        if (peer) {
          expect(
            yield* waitFor(readFacts(peer.subscriptionId), (facts) => facts.length > 0),
          ).toMatchObject([{ relativePath: "startup-only.txt" }]);
        }
        // On Linux with an active peer on the same root, libuv can deliver the queued
        // inotify event to the newly mounted watcher during startup scan, deferring the
        // fact to the debounced live flush instead of the synchronous startup commit.
        expect(
          yield* waitFor(readFacts(sub.subscriptionId), (facts) => facts.length > 0),
        ).toMatchObject([{ relativePath: "startup-only.txt", origin: "external" }]);
        expect(yield* readGap(sub.subscriptionId)).toBeNull();
      }).pipe(Effect.provide(fileLedger)),
  );

  it.live("refreshes only the live subscription's ignore rules", () =>
    watch(
      "scope-live-ignore",
      { debounceMs: 50, respectGitignore: true },
      undefined,
      (root, fs, path) =>
        Effect.gen(function* () {
          yield* fs.makeDirectory(path.join(root, "cache"));
          yield* fs.writeFileString(path.join(root, "cache", "old.txt"), "old sample");
          yield* fs.writeFileString(path.join(root, ".gitignore"), "cache/\n*.oldignore");
        }),
      ({ root, fs, path, subscription }) =>
        Effect.gen(function* () {
          const write = (n: string, v: string) => fs.writeFileString(path.join(root, n), v);
          const seen = (n: string) =>
            waitFor(readFacts(subscription.subscriptionId), (rs) =>
              rs.some((r) => r.relativePath === n),
            );
          const baseline = () => readOrigins(subscription.subscriptionId);
          yield* write(".gitignore", "*.newignore");
          yield* waitFor(baseline(), (xs) =>
            xs.some((x) => x.relativePath === "cache/old.txt" && x.present),
          );
          expect(
            (yield* readFacts(subscription.subscriptionId)).some(
              (r) => r.relativePath === "cache/old.txt",
            ),
          ).toBe(false);
          yield* write("now-visible.oldignore", "sample");
          yield* write("now-ignored.newignore", "sample");
          yield* write("barrier.txt", "sample");
          yield* seen("barrier.txt");
          const actual = (yield* readFacts(subscription.subscriptionId)).map((r) => r.relativePath);
          expect(actual).toContain("now-visible.oldignore");
          expect(actual).not.toContain("now-ignored.newignore");
          yield* fs.rename(path.join(root, ".gitignore"), path.join(root, "saved-rules"));
          yield* waitFor(baseline(), (xs) =>
            xs.some((x) => x.relativePath === "now-ignored.newignore" && x.present),
          );
          expect(
            (yield* readFacts(subscription.subscriptionId)).some(
              (r) => r.relativePath === "now-ignored.newignore",
            ),
          ).toBe(false);
          yield* write(".ignore", "cache/");
          yield* waitFor(
            baseline(),
            (xs) => !xs.some((x) => x.relativePath === "cache/old.txt" && x.present),
          );
          expect(
            (yield* readFacts(subscription.subscriptionId)).some(
              (r) => r.relativePath === "cache/old.txt",
            ),
          ).toBe(false);
          yield* fs.remove(path.join(root, ".ignore"));
          yield* waitFor(baseline(), (xs) =>
            xs.some((x) => x.relativePath === "cache/old.txt" && x.present),
          );
        }),
    ).pipe(Effect.provide(fileLedger)),
  );

  it.live("never retries pre-change facts into an ignored generation", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const sub = yield* seed(root, { debounceMs: 50, respectGitignore: true }, "policy-retry");
      yield* Effect.addFinalizer(() =>
        Deferred.succeed(release, undefined).pipe(
          Effect.andThen(stopWorkspaceFileWatch(sub.subscriptionId)),
          Effect.andThen(removeRoot(root)),
        ),
      );
      const require = NodeModule.createRequire(import.meta.url);
      const nodeFs = require("node:fs") as typeof import("node:fs");
      const mounts = vi.spyOn(nodeFs, "watch");
      NodeModule.syncBuiltinESMExports();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          mounts.mockRestore();
          NodeModule.syncBuiltinESMExports();
        }),
      );
      const sink = yield* ObservationFactSink;
      let first = true;
      const delayed = ObservationFactSink.of({
        commit: (batch, v) => {
          if (!first || !batch.facts.some((f) => f.dedupeKey.includes("later.ignored")))
            return sink.commit(batch, v);
          first = false;
          return Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(
              Effect.fail({
                _tag: "cursor_version_conflict" as const,
                subscriptionId: sub.subscriptionId,
                expectedCursorVersion: v,
                actualCursorVersion: v,
              }),
            ),
          );
        },
      });
      yield* startWorkspaceFileWatch(sub, observationReads).pipe(
        Effect.provideService(ObservationFactSink, delayed),
      );
      const mount = mounts.mock.results[mounts.mock.calls.findIndex(([dir]) => dir === root)];
      if (mount?.type !== "return") throw new Error("Node watcher did not mount");
      const policyObserved = yield* Deferred.make<void>();
      mount.value.on("change", (_event, filename) => {
        // fs.watch installed the production listener first. This listener runs after it
        // has advanced the rule generation for this exact policy file.
        if (filename?.toString() === ".gitignore") {
          Deferred.doneUnsafe(policyObserved, Effect.void);
        }
      });
      const write = (n: string, v: string) => fs.writeFileString(path.join(root, n), v);
      yield* write("later.ignored", "synthetic");
      yield* Deferred.await(entered);
      yield* write(".gitignore", "*.ignored");
      // Write completion does not imply the watcher has received its invalidation.
      yield* Deferred.await(policyObserved);
      yield* Deferred.succeed(release, undefined);
      yield* write("barrier.txt", "open");
      yield* waitFor(readFacts(sub.subscriptionId), (rs) =>
        rs.some((r) => r.relativePath === "barrier.txt"),
      );
      expect((yield* readFacts(sub.subscriptionId)).map((r) => r.relativePath)).not.toContain(
        "later.ignored",
      );
      yield* fs.writeFileString(path.join(root, ".gitignore"), "");
      // A nameless Node watch event with no individual policy notification must update the same subscription.
      mount.value.emit("change", "change", null);
      yield* waitFor(readOrigins(sub.subscriptionId), (xs) =>
        xs.some((x) => x.relativePath === "later.ignored" && x.present),
      );
      expect(yield* readGap(sub.subscriptionId)).toBe("file watcher overflow");
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("does not broaden the baseline when changed ignore rules cannot be read", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      yield* watch(
        "ignore-unavailable",
        { debounceMs: 50, respectGitignore: true },
        undefined,
        (root) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(path.join(root, ".gitignore"), "*.busy");
            yield* fs.writeFileString(path.join(root, "keep.txt"), "baseline");
          }),
        ({ root, subscription }) =>
          Effect.gen(function* () {
            const rule = path.join(root, ".gitignore");
            const fsNative = NodeModule.createRequire(import.meta.url)(
              "node:fs/promises",
            ) as typeof import("node:fs/promises");
            const readFile = fsNative.readFile.bind(fsNative);
            let deny = true;
            const spy = vi
              .spyOn(fsNative, "readFile")
              .mockImplementation((...args) =>
                deny && args[0] === rule
                  ? Promise.reject(
                      Object.assign(new Error("simulated temporary EACCES"), { code: "EACCES" }),
                    )
                  : readFile(...args),
              );
            NodeModule.syncBuiltinESMExports();
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                spy.mockRestore();
                NodeModule.syncBuiltinESMExports();
              }),
            );
            yield* fs.writeFileString(rule, "*.busy\n*.private");
            yield* fs.writeFileString(path.join(root, "sample.private"), "fixture");
            yield* waitFor(
              readGap(subscription.subscriptionId),
              (r) => r === "ignore rules could not be read completely",
            );
            expect(
              (yield* readOrigins(subscription.subscriptionId))
                .filter((x) => x.present)
                .map((x) => x.relativePath),
            ).toContain("keep.txt");
            expect(
              (yield* readFacts(subscription.subscriptionId)).some(
                (f) => f.relativePath === "sample.private",
              ),
            ).toBe(false);
            deny = false;
            yield* fs.writeFileString(path.join(root, "ok.txt"), "ready");
            yield* waitFor(readFacts(subscription.subscriptionId), (rs) =>
              rs.some((r) => r.relativePath === "ok.txt"),
            );
            expect(
              (yield* readFacts(subscription.subscriptionId)).some(
                (f) => f.relativePath === "sample.private",
              ),
            ).toBe(false);
            expect(yield* readGap(subscription.subscriptionId)).toBe(
              "ignore rules could not be read completely",
            );
          }),
      );
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("interrupting a queued start does not strand the next start", () =>
    Effect.gen(function* () {
      const { start, proceed, starting, before } = yield* pauseStartup("files-start-cancel");
      const cancelled = yield* start.pipe(Effect.forkChild({ startImmediately: true }));
      yield* Fiber.interrupt(cancelled);
      const next = yield* start.pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.succeed(proceed, undefined);
      yield* Fiber.join(starting);
      yield* Fiber.join(next).pipe(Effect.timeout("2 seconds"));
      expect(workspaceFileWatchHandleCount()).toBe(before + 1);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("stop during startup closes the session being mounted", () =>
    Effect.gen(function* () {
      const { sub, proceed, starting, before } = yield* pauseStartup("files-stop-during-start");
      const stopping = yield* stopWorkspaceFileWatch(sub.subscriptionId).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Deferred.succeed(proceed, undefined);
      yield* Fiber.join(starting);
      yield* Fiber.join(stopping);
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("persists ordered gap bounds when native startup fails after a first baseline", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const sub = yield* seed(root, { respectGitignore: false }, "files-start-gap-time");
      const id = sub.subscriptionId;
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
      );
      const clock = yield* Clock.Clock;
      let ms = Date.parse(at);
      const tick = () => ++ms;
      // Make first-scan and first-commit wall time distinct without a real timer.
      yield* startWorkspaceFileWatch(sub, {
        ...observationReads,
        readBaselineState: (sid) =>
          fs
            .remove(root, { recursive: true })
            .pipe(Effect.orDie, Effect.andThen(observationReads.readBaselineState(sid))),
      }).pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          currentTimeNanos: clock.currentTimeNanos,
          monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
          monotonicTimeNanos: clock.monotonicTimeNanos,
          sleep: (duration) => clock.sleep(duration),
          currentTimeMillisUnsafe: tick,
          currentTimeMillis: Effect.sync(tick),
        }),
      );
      const gap = (yield* observationReads.readCursor(id))?.historyGap;
      expect(gap?.reason).toBe("recursive watch unavailable");
      expect(gap?.gapFromAt).not.toBeNull();
      expect(Date.parse(gap!.gapFromAt!)).toBeLessThan(Date.parse(gap!.gapThroughAt!));
      yield* stopWorkspaceFileWatch(id);
      yield* fs.makeDirectory(root);
      yield* startWorkspaceFileWatch(sub, observationReads);
      expect((yield* observationReads.readCursor(id))?.historyGap).toEqual(gap);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("a failed gap write leaves a retriable session instead of a phantom mount", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const sub = yield* seed(root, { debounceMs: 50, respectGitignore: false }, "files-bad-mount");
      const before = workspaceFileWatchHandleCount();
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      // Establish a healthy baseline so that the injected failure is the gap
      // write after native fallback, not the first baseline write.
      yield* startWorkspaceFileWatch(sub, observationReads);
      yield* stopWorkspaceFileWatch(sub.subscriptionId);
      const failed = yield* startWorkspaceFileWatch(sub, {
        ...observationReads,
        readBaselineState: (id) =>
          fs
            .remove(root, { recursive: true })
            .pipe(Effect.orDie, Effect.andThen(observationReads.readBaselineState(id))),
        readSubscription: () => Effect.die("gap write unavailable"),
      }).pipe(Effect.exit);
      expect(failed._tag).toBe("Failure");
      yield* fs.makeDirectory(root);
      yield* startWorkspaceFileWatch(sub, observationReads);
      expect(workspaceFileWatchHandleCount()).toBe(before + 1);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("an interrupted close still drains accepted events before restarting", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sub = yield* seed(
        root,
        { debounceMs: 50, respectGitignore: false },
        "files-stop-drain",
      );
      const before = workspaceFileWatchHandleCount();
      const inCommit = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() =>
        Deferred.succeed(proceed, undefined).pipe(
          Effect.andThen(stopWorkspaceFileWatch(sub.subscriptionId)),
          Effect.andThen(removeRoot(root)),
        ),
      );
      yield* startWorkspaceFileWatch(sub, observationReads);
      yield* stopWorkspaceFileWatch(sub.subscriptionId);
      let holdFlush = false;
      yield* startWorkspaceFileWatch(sub, {
        ...observationReads,
        readSubscription: (id) =>
          holdFlush
            ? Deferred.succeed(inCommit, undefined).pipe(
                Effect.andThen(Deferred.await(proceed)),
                Effect.andThen(observationReads.readSubscription(id)),
              )
            : observationReads.readSubscription(id),
      });
      // This fixture must block the event flush, not the mount's current-version probe.
      holdFlush = true;
      yield* fs.writeFileString(path.join(root, "change.txt"), "content");
      yield* Deferred.await(inCommit);
      const stopping = yield* stopWorkspaceFileWatch(sub.subscriptionId).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      expect(workspaceFileWatchHandleCount()).toBe(before);
      const interrupt = yield* Fiber.interrupt(stopping).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const restart = yield* startWorkspaceFileWatch(sub, observationReads).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Effect.yieldNow;
      const interruptedEarly = stopping.pollUnsafe() !== undefined;
      yield* Deferred.succeed(proceed, undefined);
      yield* Fiber.join(interrupt);
      yield* Fiber.join(restart);
      expect(interruptedEarly).toBe(false);
      expect((yield* readFacts(sub.subscriptionId)).map((fact) => fact.relativePath)).toEqual([
        "change.txt",
      ]);
      expect(workspaceFileWatchHandleCount()).toBe(before + 1);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("rejects an unregistered directory, a symlink escape, and the filesystem root", () =>
    Effect.gen(function* () {
      const before = workspaceFileWatchHandleCount();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const outside = yield* makeRoot();
      yield* Effect.addFinalizer(() => removeRoot(root).pipe(Effect.andThen(removeRoot(outside))));
      const link = path.join(root, "link");
      yield* fs.symlink(outside, link);
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project-files-auth");
      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})
      `;
      const reject = (directory: string, id: string) =>
        Effect.gen(function* () {
          const config = { projectId, directory, debounceMs: 80 };
          const subscription = yield* createSubscriptionInTx({
            subscriptionId: ObservationSubscriptionId.make(id),
            sourceKind: workspaceFileSourceDefinition.kind,
            targetKey: workspaceFileTargetKey(config),
            credentialScopeKey: "host-local",
            filterDigest: workspaceFileFilterDigest(config),
            ownerKind: "project",
            ownerId: projectId,
            projectId,
            exclusiveBotId: null,
            schedule: null,
            nextDueAt: null,
            status: "active",
            createdAt: at,
            updatedAt: at,
          });
          const error = yield* Effect.flip(startWorkspaceFileWatch(subscription, observationReads));
          expect(error._tag).toBe("WorkspaceFileWatchRejected");
          expect(workspaceFileWatchHandleCount()).toBe(before);
        });
      yield* reject(outside, "files-outside");
      yield* reject(link, "files-symlink");
      yield* reject(path.join(root, "..", path.basename(outside)), "files-parent");
      const rootProject = ProjectId.make("project-files-root");
      yield* sql`
        INSERT INTO exodus_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES (${rootProject}, 'Root', '/', '[]', ${at}, ${at})
      `;
      const rootConfig = { projectId: rootProject, directory: "/", debounceMs: 80 };
      const rooted = yield* createSubscriptionInTx({
        subscriptionId: ObservationSubscriptionId.make("files-fs-root"),
        sourceKind: workspaceFileSourceDefinition.kind,
        targetKey: workspaceFileTargetKey(rootConfig),
        credentialScopeKey: "host-local",
        filterDigest: workspaceFileFilterDigest(rootConfig),
        ownerKind: "project",
        ownerId: rootProject,
        projectId: rootProject,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      const rootError = yield* Effect.flip(startWorkspaceFileWatch(rooted, observationReads));
      expect(rootError._tag).toBe("WorkspaceFileWatchRejected");
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live.each(["available", "unavailable"] as const)(
    "reads file contents for the authoritative baseline only (native mount %s)",
    (native) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* makeRoot();
        const sub = yield* seed(
          root,
          {
            respectGitignore: false,
            excludeGlobs: ["private/**"],
            debounceMs: 80,
          },
          "files-authoritative-digest",
        );
        yield* Effect.addFinalizer(() =>
          stopWorkspaceFileWatch(sub.subscriptionId).pipe(
            Effect.orDie,
            Effect.andThen(removeRoot(root)),
          ),
        );
        const visible = path.join(root, "note.txt");
        const opaque = path.join(root, "opaque.txt");
        const hidden = path.join(root, "private", "hidden.txt");
        yield* fs.makeDirectory(path.join(root, "private"));
        yield* fs.writeFileString(visible, "hello");
        yield* fs.writeFileString(opaque, "secret");
        yield* fs.writeFileString(hidden, "excluded");

        const require = NodeModule.createRequire(import.meta.url);
        const nodeFs = require("node:fs") as typeof import("node:fs");
        const nodePromises = require("node:fs/promises") as typeof import("node:fs/promises");
        const openFile = nodePromises.open.bind(nodePromises);
        const opens = vi
          .spyOn(nodePromises, "open")
          .mockImplementation((...args) =>
            args[0] === opaque
              ? Promise.reject(Object.assign(new Error("unreadable file"), { code: "EACCES" }))
              : openFile(...args),
          );
        const mounts = vi.spyOn(nodeFs, "watch");
        if (native === "unavailable")
          mounts.mockImplementation(() => {
            throw new Error("synthetic native mount failure");
          });
        NodeModule.syncBuiltinESMExports();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            opens.mockRestore();
            mounts.mockRestore();
            NodeModule.syncBuiltinESMExports();
          }),
        );

        yield* startWorkspaceFileWatch(sub, observationReads);
        for (const file of [visible, opaque]) {
          const indexes = opens.mock.calls.flatMap(([target], i) => (target === file ? [i] : []));
          expect(indexes).toHaveLength(1);
          // Even if no listener can mount, an earlier capacity probe is not the observed baseline.
          expect(opens.mock.invocationCallOrder[indexes[0]!]).toBeGreaterThan(
            mounts.mock.invocationCallOrder[0]!,
          );
        }
        expect(opens.mock.calls.some(([target]) => target === hidden)).toBe(false);
        const states = yield* readOrigins(sub.subscriptionId);
        expect(states).toHaveLength(2);
        expect(states.find((s) => s.relativePath === "note.txt")).toMatchObject({
          digest: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
          present: true,
        });
        const metadataOnly = states.find((s) => s.relativePath === "opaque.txt");
        expect(metadataOnly).toMatchObject({ present: true });
        expect(metadataOnly).not.toHaveProperty("digest");
        expect(yield* readFacts(sub.subscriptionId)).toEqual([]);
        expect(yield* readGap(sub.subscriptionId)).toBe(
          native === "unavailable" ? "recursive watch unavailable" : null,
        );
      }).pipe(Effect.provide(fileLedger)),
  );

  it.live("finishes offline rename history after interruption between durable pages", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const sub = yield* seed(root, { respectGitignore: false }, "files-paged-recovery");
      const id = sub.subscriptionId;
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.andThen(removeRoot(root))),
      );
      const entries = Array.from({ length: 130 }, (_, i) => `item-${i}`);
      yield* fs.makeDirectory(path.join(root, "old"));
      yield* Effect.forEach(entries, (name) =>
        fs.writeFileString(path.join(root, "old", name), name),
      );
      yield* startWorkspaceFileWatch(sub, observationReads);
      yield* stopWorkspaceFileWatch(id);
      yield* fs.rename(path.join(root, "old"), path.join(root, "new"));
      const sink = yield* ObservationFactSink;
      let factPages = 0;
      const interrupted = yield* startWorkspaceFileWatch(sub, observationReads).pipe(
        Effect.provideService(
          ObservationFactSink,
          ObservationFactSink.of({
            commit: (batch, version) =>
              batch.facts.length > 0 && ++factPages === 2
                ? Effect.fail({
                    _tag: "cursor_version_conflict",
                    subscriptionId: id,
                    expectedCursorVersion: version,
                    actualCursorVersion: version,
                  })
                : sink.commit(batch, version),
          }),
        ),
        Effect.exit,
      );
      expect(interrupted._tag).toBe("Failure");
      const partial = yield* readFacts(id);
      expect(partial.length).toBeGreaterThan(0);
      expect(partial.length).toBeLessThan(entries.length);
      const feed = yield* ObservationChangeFeed;
      const scope = { consumer: "automation", consumerId: "test", subscriptionId: id } as const;
      const limit = PositiveInt.make(256);
      const acknowledged = yield* feed.readAfter(scope, null, limit);
      expect(acknowledged.facts).toHaveLength(partial.length);
      yield* startWorkspaceFileWatch(sub, observationReads);
      const remaining = yield* feed.readAfter(scope, acknowledged.nextCursor, limit);
      expect(remaining.facts).toHaveLength(entries.length - partial.length);
      const identity = (fact: (typeof remaining.facts)[number]) => [
        fact.eventId,
        fact.sourceRef,
        fact.dedupeKey,
      ];
      const all = yield* feed.readAfter(scope, null, limit);
      expect(all.facts.map(identity)).toEqual(
        [...acknowledged.facts, ...remaining.facts].map(identity),
      );
      expect((yield* feed.readAfter(scope, remaining.nextCursor, limit)).facts).toHaveLength(0);
      const recovered = yield* readFacts(id);
      expect(recovered.map((f) => [f.kind, f.fromPath, f.relativePath]).toSorted()).toEqual(
        entries.map((name) => ["renamed", `old/${name}`, `new/${name}`]).toSorted(),
      );
      expect(yield* readGap(id)).toBeNull();
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("baselines existing files and coalesces create, modify, delete, and rename", () =>
    watch(
      "files-live",
      { debounceMs: 80, respectGitignore: true },
      undefined,
      (root, fs, path) => fs.writeFileString(path.join(root, "existing.txt"), "already here"),
      ({ root, subscription, fs, path }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          expect(yield* readFacts(id)).toEqual([]);
          const origins = yield* readOrigins(id);
          expect(origins).toEqual([
            expect.objectContaining({
              relativePath: "existing.txt",
              origin: "external",
              present: true,
            }),
          ]);
          yield* Effect.gen(function* () {
            const created = path.join(root, "created.txt");
            yield* fs.writeFileString(created, "one");
            yield* fs.writeFileString(created, "two");
          });
          const created = yield* waitFor(readFacts(id), (facts) =>
            facts.some((fact) => fact.relativePath === "created.txt"),
          );
          expect(created.filter((fact) => fact.relativePath === "created.txt")).toEqual([
            expect.objectContaining({ kind: "created", origin: "external", byteSize: 3 }),
          ]);
          yield* fs.writeFileString(path.join(root, "created.txt"), "changed");
          yield* waitFor(readFacts(id), (facts) =>
            facts.some((fact) => fact.relativePath === "created.txt" && fact.kind === "modified"),
          );
          yield* fs.rename(path.join(root, "created.txt"), path.join(root, "renamed.txt"));
          yield* waitFor(readFacts(id), (facts) =>
            facts.some(
              (fact) =>
                fact.kind === "renamed" &&
                fact.relativePath === "renamed.txt" &&
                fact.fromPath === "created.txt",
            ),
          );
          yield* fs.remove(path.join(root, "renamed.txt"));
          const finished = yield* waitFor(readFacts(id), (facts) =>
            facts.some((fact) => fact.kind === "deleted" && fact.relativePath === "renamed.txt"),
          );
          expect(
            finished.some(
              (fact) => fact.relativePath === "existing.txt" && fact.kind === "created",
            ),
          ).toBe(false);
          expect(workspaceFileWatchHandleCount()).toBeGreaterThan(0);
        }),
    ).pipe(Effect.provide(fileLedger)),
  );

  it.live.each(["unfiltered first", "filtered first"] as const)(
    "keeps mixed ignore subscribers isolated (%s)",
    (order) =>
      Effect.gen(function* () {
        const firstRespectsIgnore = order === "filtered first";
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* makeRoot();
        yield* Effect.addFinalizer(() => removeRoot(root));
        yield* fs.writeFileString(path.join(root, ".gitignore"), "*.ignored\n");

        const projectId = ProjectId.make("mixed-file-project");
        const config = (respectGitignore: boolean) => ({
          projectId,
          respectGitignore,
          debounceMs: 80,
        });
        const first = yield* seed(root, config(firstRespectsIgnore), "mixed-file-first");
        const otherConfig = config(!firstRespectsIgnore);
        const second = yield* createSubscriptionInTx({
          ...first,
          subscriptionId: ObservationSubscriptionId.make("mixed-file-second"),
          targetKey: workspaceFileTargetKey(otherConfig),
          filterDigest: workspaceFileFilterDigest(otherConfig),
        });
        expect(workspaceFileWatchHandleCount()).toBe(0);
        for (const sub of [first, second]) {
          yield* Effect.addFinalizer(() =>
            stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.orDie),
          );
          yield* startWorkspaceFileWatch(sub, observationReads);
          expect(yield* readGap(sub.subscriptionId)).toBeNull();
        }
        const raw = firstRespectsIgnore ? second : first;
        const filtered = firstRespectsIgnore ? first : second;
        const expectCreate = (sub: ObservationSubscription, name: string) =>
          waitFor(readFacts(sub.subscriptionId), (rows) =>
            rows.some((f) => f.kind === "created" && f.relativePath === name),
          );

        yield* fs.writeFileString(path.join(root, "both.txt"), "a");
        yield* expectCreate(raw, "both.txt");
        yield* expectCreate(filtered, "both.txt");
        yield* fs.writeFileString(path.join(root, "only.ignored"), "b");
        yield* expectCreate(raw, "only.ignored");
        yield* fs.writeFileString(path.join(root, "barrier.txt"), "c");
        yield* expectCreate(filtered, "barrier.txt");
        yield* expectCreate(raw, "barrier.txt");
        // Stop the first subscriber in both orders, so each policy is also tested as the survivor.
        yield* stopWorkspaceFileWatch(first.subscriptionId);
        yield* fs.writeFileString(path.join(root, "after.ignored"), "d");
        if (!otherConfig.respectGitignore) yield* expectCreate(second, "after.ignored");
        yield* fs.writeFileString(path.join(root, "after.txt"), "e");
        yield* expectCreate(second, "after.txt");
        yield* stopWorkspaceFileWatch(second.subscriptionId);
        expect(workspaceFileWatchHandleCount()).toBe(0);
        for (const sub of [raw, filtered]) {
          const expected = ["both.txt", "barrier.txt"];
          if (sub === raw) expected.push("only.ignored");
          if (sub === second) {
            expected.push("after.txt");
            if (sub === raw) expected.push("after.ignored");
          }
          const facts = yield* readFacts(sub.subscriptionId);
          expect(facts.map((f) => f.kind)).toEqual(expected.map(() => "created"));
          expect(facts.map((f) => f.relativePath).sort()).toEqual(expected.sort());
          expect(yield* readGap(sub.subscriptionId)).toBeNull();
        }
      }).pipe(Effect.provide(fileLedger)),
  );

  it.live("skips gitignored, excluded, and .git paths while still entering directories", () =>
    watch(
      "files-filter",
      {
        debounceMs: 80,
        respectGitignore: true,
        includeGlobs: ["*.txt"],
        excludeGlobs: ["*.log"],
      },
      undefined,
      (root, fs, path) => fs.writeFileString(path.join(root, ".gitignore"), "secret.log\n"),
      ({ root, subscription, fs, path }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          yield* Effect.gen(function* () {
            yield* fs.makeDirectory(path.join(root, "nested"));
            yield* fs.makeDirectory(path.join(root, ".git"));
            yield* fs.writeFileString(path.join(root, "keep.txt"), "keep");
            yield* fs.writeFileString(path.join(root, "nested", "inner.txt"), "inner");
            yield* fs.writeFileString(path.join(root, "note.md"), "markdown");
            yield* fs.writeFileString(path.join(root, "debug.log"), "log");
            yield* fs.writeFileString(path.join(root, "secret.log"), "secret");
            yield* fs.writeFileString(path.join(root, ".git", "config"), "git");
          });
          yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.relativePath === "nested/inner.txt"),
          );
          yield* fs.writeFileString(path.join(root, "barrier.txt"), "barrier");
          const settled = yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.relativePath === "barrier.txt"),
          );
          const paths = new Set(settled.map((fact) => fact.relativePath));
          expect(paths.has("keep.txt")).toBe(true);
          expect(paths.has("nested/inner.txt")).toBe(true);
          expect(paths.has("note.md")).toBe(false);
          expect(paths.has("debug.log")).toBe(false);
          expect(paths.has("secret.log")).toBe(false);
          expect([...paths].some((relativePath) => relativePath.startsWith(".git"))).toBe(false);
        }),
    ).pipe(Effect.provide(fileLedger)),
  );

  it.live("keeps a self-write out of the automation feed and records its entity origin", () =>
    watch(
      "files-self",
      { debounceMs: 200, respectGitignore: false },
      undefined,
      () => Effect.void,
      ({ root, subscription }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          const relativePath = "saved.txt";
          const contents = "from exodus";
          yield* WorkspaceFileSystem.WorkspaceFileSystem.pipe(
            Effect.flatMap((writer) =>
              writer.writeFile({
                cwd: root,
                relativePath,
                contents,
                origin: "bot",
                expectedAbsent: true,
              }),
            ),
            Effect.provide(rootWriter(root)),
          );
          const origins = yield* waitFor(readOrigins(id), (rows) =>
            rows.some((row) => row.relativePath === relativePath && row.origin === "exodus_write"),
          );
          expect(origins).toEqual([
            expect.objectContaining({ relativePath, origin: "exodus_write", present: true }),
          ]);
          expect(yield* readFacts(id)).toEqual([]);
        }),
    ).pipe(Effect.provide(fileLedger)),
  );

  it.live("reconciles files written while the watch was stopped", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const id = ObservationSubscriptionId.make("files-restart");
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
      );
      const before = workspaceFileWatchHandleCount();
      const subscription = yield* seed(
        root,
        { debounceMs: 80, respectGitignore: false },
        "files-restart",
      );
      yield* startWorkspaceFileWatch(subscription, observationReads);
      yield* fs.writeFileString(path.join(root, "online.txt"), "online");
      yield* waitFor(readFacts(id), (facts) =>
        facts.some((fact) => fact.relativePath === "online.txt"),
      );
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
      yield* fs.writeFileString(path.join(root, "offline.txt"), "offline");
      yield* startWorkspaceFileWatch(subscription, observationReads);
      const facts = yield* waitFor(readFacts(id), (rows) =>
        rows.some((fact) => fact.kind === "created" && fact.relativePath === "offline.txt"),
      );
      expect(facts.filter((fact) => fact.relativePath === "online.txt")).toHaveLength(1);
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT json_extract(payload_json, '$.relativePath') AS path,
        json_extract(fact_details_json, '$.automationTiming.offlineBatch') IS NOT NULL AS offline
        FROM exodus_observation_events WHERE subscription_id=${id} AND is_baseline=0 ORDER BY rowid`,
      ).toEqual([
        { path: "online.txt", offline: 0 },
        { path: "offline.txt", offline: 1 },
      ]);
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("establishes empty once and emits exactly one create after an offline change", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sub = yield* seed(
        root,
        { debounceMs: 50, respectGitignore: false },
        "files-empty-baseline",
      );
      const restart = startWorkspaceFileWatch(sub, observationReads).pipe(
        Effect.andThen(stopWorkspaceFileWatch(sub.subscriptionId)),
      );
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      yield* restart;
      const first = yield* observationReads.readBaselineState(sub.subscriptionId);
      yield* restart;
      const second = yield* observationReads.readBaselineState(sub.subscriptionId);
      yield* fs.writeFileString(path.join(root, "offline.txt"), "added while stopped");
      yield* restart;
      yield* restart;
      expect(
        (yield* readFacts(sub.subscriptionId)).map((fact) => [fact.kind, fact.relativePath]),
      ).toEqual([["created", "offline.txt"]]);
      expect(first.hasCompleteBaseline).toBe(true);
      expect(first.entities).toEqual([]);
      expect(second.cursor).toEqual(first.cursor);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("does not invent file history from an incomplete predecessor", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sub = yield* seed(
        root,
        { debounceMs: 50, respectGitignore: false },
        "files-gap-bootstrap",
      );
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      yield* fs.writeFileString(path.join(root, "before.txt"), "existed");
      yield* fs.writeFileString(path.join(root, "other.txt"), "also existed");
      yield* startWorkspaceFileWatch(sub, observationReads, { fileBudget: 1 });
      yield* stopWorkspaceFileWatch(sub.subscriptionId);
      const before = yield* observationReads.readBaselineState(sub.subscriptionId);
      expect(before.cursor?.historyGap).not.toBeNull();
      expect(before.hasCompleteBaseline).toBe(false);
      yield* fs.writeFileString(path.join(root, "offline.txt"), "unknown history");
      yield* startWorkspaceFileWatch(sub, observationReads);
      expect(yield* readFacts(sub.subscriptionId)).toEqual([]);
      const after = yield* observationReads.readBaselineState(sub.subscriptionId);
      expect(after.hasCompleteBaseline).toBe(true);
      expect(after.entities.map((row) => row.entityKey).sort()).toEqual([
        "before.txt",
        "offline.txt",
        "other.txt",
      ]);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("recovers known paths from a partial baseline without inventing a rename", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sink = yield* ObservationFactSink;
      const sub = yield* seed(root, { debounceMs: 50, respectGitignore: false }, "files-partial");
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      const bytes = "identical";
      const digest = yield* Digest.Digest;
      const sameDigest = Buffer.from(
        yield* digest.digest(Digest.sha256, new TextEncoder().encode(bytes)),
      ).toString("hex");
      yield* sink.commit(
        buildWorkspaceFileBatch({
          subscriptionId: sub.subscriptionId,
          cursor: null,
          now: at,
          facts: [],
          baseline: {
            baselineId: "partial-fixture",
            capturedAt: at,
            replacesPriorBaseline: false,
            entities: ["known.txt", "gone.txt"].map((relativePath) => ({
              entityKey: relativePath,
              observedAt: at,
              state: {
                relativePath,
                origin: "external",
                present: true,
                byteSize: bytes.length,
                mtimeNs: "1",
                entryKind: "file",
                digest: sameDigest,
              },
            })),
          },
        }),
        null,
      );
      expect(
        (yield* observationReads.readBaselineState(sub.subscriptionId)).hasCompleteBaseline,
      ).toBe(false);
      yield* fs.writeFileString(path.join(root, "known.txt"), "now modified");
      yield* fs.writeFileString(path.join(root, "unknown.txt"), bytes);
      yield* startWorkspaceFileWatch(sub, observationReads);
      expect(
        (yield* readFacts(sub.subscriptionId)).map((fact) => [fact.kind, fact.relativePath]).sort(),
      ).toEqual([
        ["deleted", "gone.txt"],
        ["modified", "known.txt"],
      ]);
      const after = yield* observationReads.readBaselineState(sub.subscriptionId);
      expect(after.hasCompleteBaseline).toBe(true);
      expect(after.entities.map((row) => row.entityKey)).toContain("unknown.txt");
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("rebuilds legacy deep-path snapshot keys without emitting new file events", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const id = ObservationSubscriptionId.make("files-key-upgrade");
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
      );
      const subscription = yield* seed(root, { debounceMs: 80, respectGitignore: false }, id);
      const segment = "p".repeat(180);
      const relativePath = [segment, segment, segment, "leaf.txt"].join("/");
      yield* Effect.gen(function* () {
        const dir = path.join(root, segment, segment, segment);
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(path.join(dir, "leaf.txt"), "deep");
        yield* fs.writeFileString(path.join(root, "short.txt"), "short");
      });
      yield* startWorkspaceFileWatch(subscription, observationReads);
      yield* stopWorkspaceFileWatch(id);
      const sql = yield* SqlClient.SqlClient;
      const cl = yield* Digest.Digest;
      const digest = Buffer.from(
        yield* cl.digest(Digest.sha256, new TextEncoder().encode(relativePath)),
      ).toString("hex");
      yield* sql`
        UPDATE exodus_observation_entities SET entity_key = ${digest}
        WHERE subscription_id = ${id} AND entity_key = ${`/sha256/${digest}`}
      `;
      yield* startWorkspaceFileWatch(subscription, observationReads);
      const rows = yield* sql<{ entityKey: string; path: string }>`
        SELECT entity_key AS entityKey, json_extract(state_json, '$.relativePath') AS path
        FROM exodus_observation_entities WHERE subscription_id = ${id} ORDER BY entity_key
      `;
      expect(rows).toEqual([
        { entityKey: `/sha256/${digest}`, path: relativePath },
        { entityKey: "short.txt", path: "short.txt" },
      ]);
      expect(yield* readFacts(id)).toEqual([]);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("ignored subtrees do not spend the visible workspace's rule budget", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sub = yield* seed(
        root,
        { debounceMs: 50, respectGitignore: true, includeGlobs: ["**/*.txt"] },
        "rule-budget",
      );
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(sub.subscriptionId).pipe(Effect.andThen(removeRoot(root))),
      );
      const write = (name: string, text: string) => fs.writeFileString(path.join(root, name), text);
      yield* fs.makeDirectory(path.join(root, "a-cache"));
      yield* fs.makeDirectory(path.join(root, "z-notes"));
      yield* write(".gitignore", "a-cache/");
      yield* write("z-notes/.gitignore", "*.scratch.txt");
      yield* write("z-notes/scratch.scratch.txt", "fixture");
      yield* write("z-notes/ordinary.txt", "fixture");
      yield* write("root.txt", "fixture");
      yield* startWorkspaceFileWatch(sub, observationReads, { directoryBudget: 2 });
      const names = (yield* readOrigins(sub.subscriptionId))
        .filter((row) => row.present)
        .map((row) => row.relativePath)
        .sort();
      expect(names).toEqual(["root.txt", "z-notes/ordinary.txt"]);
      expect(yield* readGap(sub.subscriptionId)).toBeNull();
      yield* write("z-notes/new.scratch.txt", "ignored");
      yield* write("z-notes/new.txt", "visible");
      const facts = yield* waitFor(readFacts(sub.subscriptionId), (rows) =>
        rows.some((row) => row.relativePath === "z-notes/new.txt"),
      );
      expect(facts.some((row) => row.relativePath === "z-notes/new.scratch.txt")).toBe(false);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("records a scan overflow gap and keeps it after a later fact", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(ObservationSubscriptionId.make("files-gap")).pipe(
          Effect.orDie,
          Effect.andThen(stopWorkspaceFileWatch(ObservationSubscriptionId.make("files-dir-gap"))),
          Effect.orDie,
          Effect.andThen(removeRoot(root)),
        ),
      );
      const before = workspaceFileWatchHandleCount();
      yield* Effect.gen(function* () {
        yield* fs.writeFileString(path.join(root, "a.txt"), "a");
        yield* fs.writeFileString(path.join(root, "b.txt"), "b");
        yield* fs.makeDirectory(path.join(root, "child"));
      });
      const files = yield* seed(root, { debounceMs: 80, respectGitignore: false }, "files-gap");
      yield* startWorkspaceFileWatch(files, observationReads, { fileBudget: 1 });
      expect(yield* readGap(files.subscriptionId)).toBe(
        "baseline scan exceeded the safe file limit",
      );
      expect(yield* readFacts(files.subscriptionId)).toEqual([]);
      yield* stopWorkspaceFileWatch(files.subscriptionId);

      const directories = yield* seed(
        root,
        { debounceMs: 80, respectGitignore: true },
        "files-dir-gap",
      );
      yield* startWorkspaceFileWatch(directories, observationReads, { directoryBudget: 1 });
      expect(yield* readGap(directories.subscriptionId)).toBe("inotify directory budget exceeded");
      expect(workspaceFileWatchHandleCount()).toBe(before + 1);
      yield* fs.writeFileString(path.join(root, "later.txt"), "later");
      yield* waitFor(readFacts(directories.subscriptionId), (facts) =>
        facts.some((fact) => fact.relativePath === "later.txt"),
      );
      expect(yield* readGap(directories.subscriptionId)).toBe("inotify directory budget exceeded");
      yield* stopWorkspaceFileWatch(directories.subscriptionId);
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(
      Effect.ensuring(
        stopWorkspaceFileWatch(ObservationSubscriptionId.make("files-gap")).pipe(Effect.orDie),
      ),
      Effect.ensuring(
        stopWorkspaceFileWatch(ObservationSubscriptionId.make("files-dir-gap")).pipe(Effect.orDie),
      ),
      Effect.provide(fileLedger),
    ),
  );

  it.live(
    "emits exactly once after both immediate commit attempts fail, without another write",
    () =>
      watch(
        "files-retry",
        { debounceMs: 80, respectGitignore: false },
        undefined,
        () => Effect.void,
        ({ root, subscription, fs, path }) =>
          Effect.gen(function* () {
            const id = subscription.subscriptionId;
            yield* fs.writeFileString(path.join(root, "note.txt"), "one");
            yield* waitFor(readFacts(id), (rows) =>
              rows.some(
                (fact) =>
                  fact.relativePath === "note.txt" &&
                  fact.kind === "created" &&
                  fact.byteSize === 3,
              ),
            );
            // No second write is needed to recover the dropped commits. Drain the real
            // watcher and reconcile again: neither path may duplicate the durable fact.
            yield* stopWorkspaceFileWatch(id);
            yield* startWorkspaceFileWatch(subscription, observationReads);
            const facts = yield* readFacts(id);
            expect(facts.filter((fact) => fact.relativePath === "note.txt")).toEqual([
              expect.objectContaining({ kind: "created", relativePath: "note.txt", byteSize: 3 }),
            ]);
          }),
      ).pipe(Effect.provide(flakyFileLedger)),
  );

  it.live("keeps a baseline file when a child directory read fails, then recovers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* makeRoot();
      const child = path.join(root, "child");
      const id = ObservationSubscriptionId.make("files-unread");
      yield* Effect.addFinalizer(() =>
        fs
          .chmod(child, 0o755)
          .pipe(
            Effect.ignore,
            Effect.andThen(stopWorkspaceFileWatch(id)),
            Effect.orDie,
            Effect.andThen(removeRoot(root)),
          ),
      );
      const before = workspaceFileWatchHandleCount();
      yield* Effect.gen(function* () {
        yield* fs.makeDirectory(child);
        yield* fs.writeFileString(path.join(child, "keep.txt"), "keep");
      });
      const subscription = yield* seed(
        root,
        { debounceMs: 80, respectGitignore: false },
        "files-unread",
      );
      yield* startWorkspaceFileWatch(subscription, observationReads);
      expect(
        (yield* readOrigins(id)).find((row) => row.relativePath === "child/keep.txt")?.present,
      ).toBe(true);
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
      yield* fs.chmod(child, 0o000);
      yield* startWorkspaceFileWatch(subscription, observationReads);
      expect(yield* readFacts(id)).toEqual([]);
      expect(
        (yield* readOrigins(id)).find((row) => row.relativePath === "child/keep.txt")?.present,
      ).toBe(true);
      expect(yield* readGap(id)).toBe("directory read failed");
      yield* stopWorkspaceFileWatch(id);
      yield* fs.chmod(child, 0o755);
      yield* startWorkspaceFileWatch(subscription, observationReads);
      expect(yield* readFacts(id)).toEqual([]);
      expect(
        (yield* readOrigins(id)).find((row) => row.relativePath === "child/keep.txt")?.present,
      ).toBe(true);
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("commits a later short path after a long path and a long rename", () =>
    watch(
      "files-long-path",
      { debounceMs: 80, respectGitignore: false },
      undefined,
      () => Effect.void,
      ({ root, subscription, fs, path }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          const segment = "p".repeat(180);
          const relativeDir = [segment, segment, segment].join("/");
          const directory = path.join(root, segment, segment, segment);
          const longPath = `${relativeDir}/leaf.txt`;
          const renamedPath = `${relativeDir}/renamed.txt`;
          expect(longPath.length).toBeGreaterThan(512);
          expect(renamedPath.length).toBeGreaterThan(512);
          yield* Effect.gen(function* () {
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(path.join(directory, "leaf.txt"), "leaf");
          });
          const created = yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.relativePath === longPath && fact.kind === "created"),
          );
          expect(created.find((fact) => fact.relativePath === longPath)?.relativePath).toBe(
            longPath,
          );
          yield* fs.writeFileString(path.join(root, "short-a.txt"), "a");
          yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.kind === "created" && fact.relativePath === "short-a.txt"),
          );
          yield* Effect.gen(function* () {
            yield* fs.rename(path.join(directory, "leaf.txt"), path.join(directory, "renamed.txt"));
            yield* fs.writeFileString(path.join(root, "short-b.txt"), "b");
          });
          const settled = yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.kind === "created" && fact.relativePath === "short-b.txt"),
          );
          expect(settled.some((fact) => fact.relativePath === "short-a.txt")).toBe(true);
          expect(settled.some((fact) => fact.relativePath === "short-b.txt")).toBe(true);
          expect(
            settled.some((fact) => fact.relativePath === renamedPath || fact.fromPath === longPath),
          ).toBe(true);
        }),
    ).pipe(Effect.provide(fileLedger)),
  );
});
