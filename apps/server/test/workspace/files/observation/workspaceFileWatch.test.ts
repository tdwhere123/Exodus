import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { ObservationInstant, type ObservationSubscription } from "@exodus/contracts/observation";
import {
  ObservationSubscriptionId,
  ProjectId,
  type ObservationSubscriptionId as SubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ObservationFactSinkLive from "../../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../../src/observation/feed/ObservationFeedLive.ts";
import { createSubscriptionInTx } from "../../../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import { noteSelfWrite } from "../../../../src/workspace/files/leases/selfWriteLog.ts";
import {
  WorkspaceFileSubscriptionConfig,
  isDeniedWatchRoot,
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
  type WorkspaceFileSubscriptionConfig as FileConfig,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import {
  startWorkspaceFileWatch,
  stopWorkspaceFileWatch,
  workspaceFileWatchHandleCount,
  type WorkspaceFileWatchOptions,
} from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";

const at = ObservationInstant.make("2026-12-05T07:00:00.000Z");
const decodeFileConfig = Schema.decodeOption(WorkspaceFileSubscriptionConfig);

const fileLedger = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(Sqlite.layerMemory),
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
  read.pipe(
    Effect.map((value) => ({ value, matched: ready(value) })),
    Effect.repeat({
      until: (sample) => sample.matched,
      times: 79,
      schedule: Schedule.spaced("100 millis"),
    }),
    Effect.flatMap(({ value, matched }) =>
      matched
        ? Effect.succeed(value)
        : Effect.die(`Timed out waiting for workspace file observation: ${JSON.stringify(value)}`),
    ),
  );

const makeRoot = () =>
  Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-files-")).then((dir) =>
      NodeFSP.realpath(dir),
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
    INSERT INTO projection_projects (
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
  Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));

const watch = <A, E, R>(
  id: string,
  config: FileConfig,
  options: WorkspaceFileWatchOptions | undefined,
  prepare: (root: string) => Promise<void>,
  body: (input: {
    readonly root: string;
    readonly subscription: ObservationSubscription;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const root = yield* makeRoot();
    const subscriptionId = ObservationSubscriptionId.make(id);
    yield* Effect.addFinalizer(() =>
      stopWorkspaceFileWatch(subscriptionId).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
    );
    yield* Effect.promise(() => prepare(root));
    const before = workspaceFileWatchHandleCount();
    const subscription = yield* seed(root, config, id);
    yield* startWorkspaceFileWatch(subscription, options);
    yield* body({ root, subscription });
    yield* stopWorkspaceFileWatch(subscription.subscriptionId);
    expect(workspaceFileWatchHandleCount()).toBe(before);
  });

describe("workspace file observation", { concurrent: false }, () => {
  it("declares a host-local push source and refuses an unbound config", () => {
    expect(workspaceFileSourceDefinition.kind).toBe("builtin.workspace-files");
    expect(workspaceFileSourceDefinition.trustTier).toBe("host_local");
    expect([...workspaceFileSourceDefinition.supportedCoverageModes]).toEqual([
      "push_stream",
      "latest_snapshot",
    ]);
    expect(decodeFileConfig({})._tag).toBe("None");
    expect(
      decodeFileConfig({ debounceMs: 10 })._tag,
    ).toBe("None");
    const home = NodeOS.homedir();
    const separator = NodePath.sep;
    expect(isDeniedWatchRoot(NodePath.join(home, ".ssh"), home, separator)).toBe(true);
    expect(isDeniedWatchRoot(NodePath.join(home, ".t3", "agents"), home, separator)).toBe(true);
    expect(isDeniedWatchRoot(NodePath.join(home, "work"), home, separator)).toBe(false);
    expect(workspaceFileWatchHandleCount()).toBe(0);
  });

  it.live("rejects an unregistered directory, a symlink escape, and the filesystem root", () =>
    Effect.gen(function* () {
      const before = workspaceFileWatchHandleCount();
      const root = yield* makeRoot();
      const outside = yield* makeRoot();
      yield* Effect.addFinalizer(() => removeRoot(root).pipe(Effect.andThen(removeRoot(outside))));
      const link = NodePath.join(root, "link");
      yield* Effect.promise(() => NodeFSP.symlink(outside, link));
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project-files-auth");
      yield* sql`
        INSERT INTO projection_projects (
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
          const error = yield* Effect.flip(startWorkspaceFileWatch(subscription));
          expect(error._tag).toBe("WorkspaceFileWatchRejected");
          expect(workspaceFileWatchHandleCount()).toBe(before);
        });
      yield* reject(outside, "files-outside");
      yield* reject(link, "files-symlink");
      yield* reject(NodePath.join(root, "..", NodePath.basename(outside)), "files-parent");
      const rootProject = ProjectId.make("project-files-root");
      yield* sql`
        INSERT INTO projection_projects (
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
      const rootError = yield* Effect.flip(startWorkspaceFileWatch(rooted));
      expect(rootError._tag).toBe("WorkspaceFileWatchRejected");
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("baselines existing files and coalesces create, modify, delete, and rename", () =>
    watch(
      "files-live",
      { debounceMs: 80, respectGitignore: true },
      undefined,
      async (root) => {
        await NodeFSP.writeFile(NodePath.join(root, "existing.txt"), "already here");
      },
      ({ root, subscription }) =>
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
          yield* Effect.sync(() => {
            const created = NodePath.join(root, "created.txt");
            NodeFS.writeFileSync(created, "one");
            NodeFS.writeFileSync(created, "two");
          });
          const created = yield* waitFor(readFacts(id), (facts) =>
            facts.some((fact) => fact.relativePath === "created.txt"),
          );
          expect(created.filter((fact) => fact.relativePath === "created.txt")).toEqual([
            expect.objectContaining({ kind: "created", origin: "external", byteSize: 3 }),
          ]);
          yield* Effect.sync(() => {
            NodeFS.writeFileSync(NodePath.join(root, "created.txt"), "changed");
          });
          yield* waitFor(readFacts(id), (facts) =>
            facts.some((fact) => fact.relativePath === "created.txt" && fact.kind === "modified"),
          );
          yield* Effect.sync(() => {
            NodeFS.renameSync(
              NodePath.join(root, "created.txt"),
              NodePath.join(root, "renamed.txt"),
            );
          });
          yield* waitFor(readFacts(id), (facts) =>
            facts.some(
              (fact) =>
                fact.kind === "renamed" &&
                fact.relativePath === "renamed.txt" &&
                fact.fromPath === "created.txt",
            ),
          );
          yield* Effect.sync(() => {
            NodeFS.unlinkSync(NodePath.join(root, "renamed.txt"));
          });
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
      async (root) => {
        await NodeFSP.writeFile(NodePath.join(root, ".gitignore"), "secret.log\n");
      },
      ({ root, subscription }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          yield* Effect.sync(() => {
            NodeFS.mkdirSync(NodePath.join(root, "nested"));
            NodeFS.mkdirSync(NodePath.join(root, ".git"));
            NodeFS.writeFileSync(NodePath.join(root, "keep.txt"), "keep");
            NodeFS.writeFileSync(NodePath.join(root, "nested", "inner.txt"), "inner");
            NodeFS.writeFileSync(NodePath.join(root, "note.md"), "markdown");
            NodeFS.writeFileSync(NodePath.join(root, "debug.log"), "log");
            NodeFS.writeFileSync(NodePath.join(root, "secret.log"), "secret");
            NodeFS.writeFileSync(NodePath.join(root, ".git", "config"), "git");
          });
          yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.relativePath === "nested/inner.txt"),
          );
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "barrier.txt"), "barrier"));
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
      async () => undefined,
      ({ root, subscription }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          const relativePath = "saved.txt";
          const contents = "from exodus";
          const stat = yield* Effect.promise(async () => {
            const absolute = NodePath.join(root, relativePath);
            await NodeFSP.writeFile(absolute, contents);
            return await NodeFSP.lstat(absolute, { bigint: true });
          });
          const atMs = yield* Clock.currentTimeMillis;
          noteSelfWrite({
            cwd: root,
            relativePath,
            digest: NodeCrypto.createHash("sha256").update(contents).digest("hex"),
            mtimeNs: stat.mtimeNs.toString(),
            byteSize: Number(stat.size),
            origin: "bot",
            atMs,
          });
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
      yield* startWorkspaceFileWatch(subscription);
      yield* Effect.sync(() => {
        NodeFS.writeFileSync(NodePath.join(root, "online.txt"), "online");
      });
      yield* waitFor(readFacts(id), (facts) =>
        facts.some((fact) => fact.relativePath === "online.txt"),
      );
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
      yield* Effect.sync(() => {
        NodeFS.writeFileSync(NodePath.join(root, "offline.txt"), "offline");
      });
      yield* startWorkspaceFileWatch(subscription);
      const facts = yield* waitFor(readFacts(id), (rows) =>
        rows.some((fact) => fact.kind === "created" && fact.relativePath === "offline.txt"),
      );
      expect(facts.filter((fact) => fact.relativePath === "online.txt")).toHaveLength(1);
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
    }).pipe(Effect.provide(fileLedger)),
  );

  it.live("rebuilds legacy deep-path snapshot keys without emitting new file events", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const id = ObservationSubscriptionId.make("files-key-upgrade");
      yield* Effect.addFinalizer(() =>
        stopWorkspaceFileWatch(id).pipe(Effect.orDie, Effect.andThen(removeRoot(root))),
      );
      const subscription = yield* seed(root, { debounceMs: 80, respectGitignore: false }, id);
      const segment = "p".repeat(180);
      const relativePath = [segment, segment, segment, "leaf.txt"].join("/");
      yield* Effect.promise(async () => {
        const dir = NodePath.join(root, segment, segment, segment);
        await NodeFSP.mkdir(dir, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(dir, "leaf.txt"), "deep");
        await NodeFSP.writeFile(NodePath.join(root, "short.txt"), "short");
      });
      yield* startWorkspaceFileWatch(subscription);
      yield* stopWorkspaceFileWatch(id);
      const sql = yield* SqlClient.SqlClient;
      const digest = NodeCrypto.createHash("sha256").update(relativePath).digest("hex");
      yield* sql`
        UPDATE exodus_observation_entities SET entity_key = ${digest}
        WHERE subscription_id = ${id} AND entity_key = ${`/sha256/${digest}`}
      `;
      yield* startWorkspaceFileWatch(subscription);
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

  it.live("records a scan overflow gap and keeps it after a later fact", () =>
    Effect.gen(function* () {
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
      yield* Effect.promise(async () => {
        await NodeFSP.writeFile(NodePath.join(root, "a.txt"), "a");
        await NodeFSP.writeFile(NodePath.join(root, "b.txt"), "b");
        await NodeFSP.mkdir(NodePath.join(root, "child"));
      });
      const files = yield* seed(root, { debounceMs: 80, respectGitignore: false }, "files-gap");
      yield* startWorkspaceFileWatch(files, { fileBudget: 1 });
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
      yield* startWorkspaceFileWatch(directories, { directoryBudget: 1 });
      expect(yield* readGap(directories.subscriptionId)).toBe("inotify directory budget exceeded");
      expect(workspaceFileWatchHandleCount()).toBe(before + 1);
      yield* Effect.sync(() => {
        NodeFS.writeFileSync(NodePath.join(root, "later.txt"), "later");
      });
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

  it.live("emits exactly once after both immediate commit attempts fail, without another write", () =>
    watch(
      "files-retry",
      { debounceMs: 80, respectGitignore: false },
      undefined,
      async () => undefined,
      ({ root, subscription }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          yield* Effect.sync(() => {
            NodeFS.writeFileSync(NodePath.join(root, "note.txt"), "one");
          });
          let stable = 0;
          const facts = yield* waitFor(readFacts(id), (rows) => {
            const created = rows.filter((fact) => fact.relativePath === "note.txt");
            const once =
              created.length === 1 && created[0]?.kind === "created" && created[0]?.byteSize === 3;
            stable = once ? stable + 1 : 0;
            return stable >= 3;
          });
          expect(facts.filter((fact) => fact.relativePath === "note.txt")).toEqual([
            expect.objectContaining({ kind: "created", relativePath: "note.txt", byteSize: 3 }),
          ]);
        }),
    ).pipe(Effect.provide(flakyFileLedger)),
  );

  it.live("keeps a baseline file when a child directory read fails, then recovers", () =>
    Effect.gen(function* () {
      const root = yield* makeRoot();
      const child = NodePath.join(root, "child");
      const id = ObservationSubscriptionId.make("files-unread");
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => NodeFSP.chmod(child, 0o755).catch(() => undefined)).pipe(
          Effect.andThen(stopWorkspaceFileWatch(id)),
          Effect.orDie,
          Effect.andThen(removeRoot(root)),
        ),
      );
      const before = workspaceFileWatchHandleCount();
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(child);
        await NodeFSP.writeFile(NodePath.join(child, "keep.txt"), "keep");
      });
      const subscription = yield* seed(
        root,
        { debounceMs: 80, respectGitignore: false },
        "files-unread",
      );
      yield* startWorkspaceFileWatch(subscription);
      expect(
        (yield* readOrigins(id)).find((row) => row.relativePath === "child/keep.txt")?.present,
      ).toBe(true);
      yield* stopWorkspaceFileWatch(id);
      expect(workspaceFileWatchHandleCount()).toBe(before);
      yield* Effect.promise(() => NodeFSP.chmod(child, 0o000));
      yield* startWorkspaceFileWatch(subscription);
      expect(yield* readFacts(id)).toEqual([]);
      expect(
        (yield* readOrigins(id)).find((row) => row.relativePath === "child/keep.txt")?.present,
      ).toBe(true);
      expect(yield* readGap(id)).toBe("directory read failed");
      yield* stopWorkspaceFileWatch(id);
      yield* Effect.promise(() => NodeFSP.chmod(child, 0o755));
      yield* startWorkspaceFileWatch(subscription);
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
      async () => undefined,
      ({ root, subscription }) =>
        Effect.gen(function* () {
          const id = subscription.subscriptionId;
          const segment = "p".repeat(180);
          const relativeDir = [segment, segment, segment].join("/");
          const directory = NodePath.join(root, segment, segment, segment);
          const longPath = `${relativeDir}/leaf.txt`;
          const renamedPath = `${relativeDir}/renamed.txt`;
          expect(longPath.length).toBeGreaterThan(512);
          expect(renamedPath.length).toBeGreaterThan(512);
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(directory, { recursive: true });
            await NodeFSP.writeFile(NodePath.join(directory, "leaf.txt"), "leaf");
          });
          const created = yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.relativePath === longPath && fact.kind === "created"),
          );
          expect(created.find((fact) => fact.relativePath === longPath)?.relativePath).toBe(
            longPath,
          );
          yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "short-a.txt"), "a"));
          yield* waitFor(readFacts(id), (rows) =>
            rows.some((fact) => fact.kind === "created" && fact.relativePath === "short-a.txt"),
          );
          yield* Effect.promise(async () => {
            await NodeFSP.rename(
              NodePath.join(directory, "leaf.txt"),
              NodePath.join(directory, "renamed.txt"),
            );
            await NodeFSP.writeFile(NodePath.join(root, "short-b.txt"), "b");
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
