// Standalone file-observation fanout probe. Requires the repository's pinned Node and installed packages.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@exodus/shared/HostProcess";

const counts = [1, 5, 20];
const selected = process.env.EXODUS_BENCH_WATCHERS
  ? [Number(process.env.EXODUS_BENCH_WATCHERS)]
  : counts;
NodeAssert.ok(selected.every((n) => counts.includes(n)));
// The 128 MiB start floor is a preflight, not a measured requirement. Keep a reserve during the run.
const diskCaps = {
  minStartBytes: 128 * 1024 ** 2,
  minRemainingBytes: 32 * 1024 ** 2,
  maxSqliteBytes: 128 * 1024 ** 2,
};
const disk = (path) => {
  const f = NodeFS.statfsSync(path);
  return { type: f.type, availableBytes: f.bavail * f.bsize };
};
const packet = (x) => {
  const samples = [
    ...x.fanoutMs.map((value) => ({ name: "all_subscribers_ledger_visible", unit: "ms", value })),
    ...Object.entries(x.rssBytes).map(([part, value]) => ({
      name: "process_rss_" + part,
      unit: "bytes",
      value,
    })),
  ];
  return {
    schemaVersion: 1,
    runId: process.env.EXODUS_BENCH_RUN_ID || null,
    metric: "file-watch-fanout",
    fixture: x.fixture,
    scenario: "concurrent-subscribers-" + x.watchers,
    sourceSha: process.env.EXODUS_BENCH_SOURCE_SHA || null,
    sourceVerification: process.env.EXODUS_BENCH_SOURCE_STATE || "NOT_VERIFIED",
    env: { node: x.node, platform: x.platform, arch: x.arch, filesystem: x.filesystem },
    warmup: x.warmup,
    repetitions: x.rounds,
    samples,
    status: "MEASURED",
    prerequisites: [
      "installed repository dependencies",
      "pinned Node",
      "working filesystem watcher and SQLite",
      "isolated temporary project",
    ],
    summary: {
      p50Ms: x.p50Ms,
      p95Ms: x.p95Ms,
      coverage: x.coverage,
      debounceMs: x.debounceMs,
      pollMs: x.pollMs,
      measuredFacts: x.measuredFacts,
      releasedHandles: x.releasedHandles,
      peakSampledSqliteBytes: x.peakSampledSqliteBytes,
      diskCaps,
    },
  };
};
const rounds = Number(process.env.EXODUS_BENCH_ROUNDS ?? 20);
NodeAssert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 100);
// A benchmark does not need provider keys, real user homes, Git config or ambient Node flags.
function workerEnvironment(privatePath) {
  return {
    PATH: NodePath.dirname(process.execPath),
    ...(HostProcess.Platform.defaultValue() === "win32" && process.env.SystemRoot
      ? { SystemRoot: process.env.SystemRoot }
      : {}),
    HOME: privatePath,
    USERPROFILE: privatePath,
    APPDATA: privatePath,
    LOCALAPPDATA: privatePath,
    XDG_CONFIG_HOME: privatePath,
    XDG_CACHE_HOME: privatePath,
    XDG_DATA_HOME: privatePath,
    TMPDIR: privatePath,
    TMP: privatePath,
    TEMP: privatePath,
    TZ: "UTC",
    EXODUS_BENCH_ROUNDS: String(rounds),
  };
}
const worker = Number(process.argv[2]);
if (!process.argv[2]) {
  const workingRoot = NodeFS.realpathSync(
    NodePath.resolve(process.env.EXODUS_BENCH_TMPROOT || NodeOS.tmpdir()),
  );
  const initial = disk(workingRoot);
  if (initial.availableBytes < diskCaps.minStartBytes)
    throw new Error(
      JSON.stringify({
        reason: "insufficient fixture space before startup",
        disk: initial,
        diskCaps,
      }),
    );
  for (const n of selected) {
    const fixture = NodeFS.realpathSync(
      NodeFS.mkdtempSync(NodePath.join(workingRoot, "exodus-observation-bench-")),
    );
    try {
      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [NodeURL.fileURLToPath(import.meta.url), String(n)],
        {
          cwd: fixture,
          encoding: "utf8",
          timeout: 180_000,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
          env: {
            ...workerEnvironment(fixture),
            EXODUS_BENCH_PARENT: fixture,
          },
        },
      );
      if (result.error)
        throw new Error(
          JSON.stringify({
            watchers: n,
            reason: result.error.code ?? result.error.message,
            signal: result.signal,
            stderr: result.stderr,
            stdout: result.stdout,
          }),
        );
      if (result.status !== 0) {
        throw new Error(
          JSON.stringify({
            watchers: n,
            exitCode: result.status,
            signal: result.signal,
            stderr: result.stderr,
            stdout: result.stdout,
          }),
        );
      }
      const rows = result.stdout.trim().split("\n");
      const output = JSON.parse(rows.pop());
      if (rows.length) process.stderr.write(rows.join("\n") + "\n");
      console.log(JSON.stringify(packet(output)));
    } finally {
      NodeFS.rmSync(fixture, { recursive: true, force: true });
    }
  }
} else {
  NodeAssert.ok(counts.includes(worker) && process.env.EXODUS_BENCH_PARENT);
  const ownedParent = NodeFS.realpathSync(process.env.EXODUS_BENCH_PARENT);
  const fixturePath = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(ownedParent, "sample-")),
  );
  try {
    const clean = workerEnvironment(fixturePath);
    for (const key of Object.keys(process.env))
      if (!Object.hasOwn(clean, key)) delete process.env[key];
    Object.assign(process.env, clean);
    process.chdir(fixturePath);
    NodeFS.mkdirSync(NodePath.join(fixturePath, "project"), { mode: 0o700 });
    const root = NodePath.join(fixturePath, "project");
    const filesystem = disk(fixturePath);
    let peakSampledSqliteBytes = 0;
    function checkDisk() {
      const used = ["store.sqlite", "store.sqlite-wal", "store.sqlite-shm"].reduce(
        (n, name) =>
          n +
          (NodeFS.statSync(NodePath.join(fixturePath, name), { throwIfNoEntry: false })?.size || 0),
        0,
      );
      peakSampledSqliteBytes = Math.max(used, peakSampledSqliteBytes);
      const now = disk(fixturePath);
      if (used > diskCaps.maxSqliteBytes || now.availableBytes < diskCaps.minRemainingBytes)
        throw new Error(
          JSON.stringify({
            reason: "fixture space pressure",
            used,
            peakSampledSqliteBytes,
            disk: now,
            diskCaps,
          }),
        );
    }
    const [
      Effect,
      Layer,
      Sql,
      NodeServices,
      Crypto,
      Source,
      Store,
      Sink,
      Feed,
      Events,
      Db,
      File,
      Watch,
    ] = await Promise.all([
      import("effect/Effect"),
      import("effect/Layer"),
      import("effect/sql/SqlClient"),
      import("@effect/platform-node/NodeServices"),
      import("@effect/platform-node/NodeCrypto"),
      import("../../../../packages/observation-core/src/source.ts"),
      import("../../../../apps/server/src/observation/truth/observationStore.ts"),
      import("../../../../apps/server/src/observation/fact-sink/ObservationFactSinkLive.ts"),
      import("../../../../apps/server/src/observation/feed/ObservationFeedLive.ts"),
      import("../../../../apps/server/src/platform/sqlite/OrchestrationEventStore.ts"),
      import("../../../../apps/server/src/platform/sqlite/Sqlite.ts"),
      import("../../../../apps/server/src/workspace/files/observation/workspaceFileSource.ts"),
      import("../../../../apps/server/src/workspace/files/observation/workspaceFileWatch.ts"),
    ]);
    await import("../../../../apps/server/src/composition/startup/migrations/Migrations.ts");
    const ledger = Layer.merge(Sink.layer, Feed.layer).pipe(
      Layer.provideMerge(Events.layer),
      Layer.provide(Source.layerFromDefinitions([File.workspaceFileSourceDefinition])),
      Layer.provideMerge(Db.layerFromPath(NodePath.join(fixturePath, "store.sqlite"))),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, Crypto.layer)),
    );
    const reads = {
      readBaselineState: Feed.readObservationLedgerBaselineState,
      readCursor: Feed.readObservationLedgerCursor,
      readSubscription: Store.readSubscriptionInTx,
    };
    const at = new Date().toISOString();
    const debounceMs = 50,
      pollMs = 5;
    const queryP = (v, p) => [...v].sort((a, b) => a - b)[Math.ceil(v.length * p) - 1];
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* Sql.SqlClient;
          const ids = [];
          const projectId = "bench-observers";
          yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId},'Synthetic',${root},'[]',${at},${at})`;
          const rssBefore = process.memoryUsage.rss();
          const before = Watch.workspaceFileWatchHandleCount();
          for (let i = 0; i < worker; i++) {
            const id = "bench-watch-" + i;
            // Distinct persisted filters on one real project; the common workload matches every one.
            const config = {
              projectId,
              debounceMs,
              respectGitignore: true,
              excludeGlobs: ["unused-" + i],
            };
            const sub = yield* Store.createSubscriptionInTx({
              subscriptionId: id,
              sourceKind: File.workspaceFileSourceDefinition.kind,
              targetKey: File.workspaceFileTargetKey(config),
              credentialScopeKey: "host-local",
              filterDigest: File.workspaceFileFilterDigest(config),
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
            yield* Effect.addFinalizer(() => Watch.stopWorkspaceFileWatch(id).pipe(Effect.orDie));
            yield* Watch.startWorkspaceFileWatch(sub, reads);
            ids.push(id);
          }
          const mounted = Watch.workspaceFileWatchHandleCount() - before;
          NodeAssert.equal(mounted, worker);
          const rssMounted = process.memoryUsage.rss(),
            timings = [];
          let watermark = 0;
          for (let i = 0; i <= rounds; i++) {
            checkDisk();
            const relativePath = "probe-" + i + ".txt";
            const start = performance.now();
            yield* Effect.promise(() =>
              NodeFSP.writeFile(NodePath.join(root, relativePath), String(i)),
            );
            while (true) {
              const rows =
                yield* sql`SELECT rowid AS ordinal,subscription_id AS id,payload_json AS payload
          FROM exodus_observation_events WHERE is_baseline=0 AND rowid>${watermark} ORDER BY rowid`;
              for (const r of rows) {
                const fact = JSON.parse(r.payload);
                NodeAssert.equal(fact.kind, "created");
                NodeAssert.equal(fact.relativePath, relativePath);
              }
              if (rows.length >= worker) {
                NodeAssert.deepEqual(rows.map((r) => r.id).sort(), [...ids].sort());
                if (i > 0) timings.push(performance.now() - start);
                watermark = rows.at(-1).ordinal;
                break;
              }
              if (performance.now() - start > 10_000)
                throw new Error(
                  JSON.stringify({
                    reason: "fact fanout timeout",
                    relativePath,
                    elapsed: performance.now() - start,
                    delivered: rows.map((r) => r.id),
                    missing: ids.filter((id) => !rows.some((r) => r.id === id)),
                    priorRoundsMs: timings,
                  }),
                );
              yield* Effect.sleep(pollMs);
            }
          }
          checkDisk();
          const rssActive = process.memoryUsage.rss();
          for (const id of ids) yield* Watch.stopWorkspaceFileWatch(id);
          NodeAssert.equal(Watch.workspaceFileWatchHandleCount(), before);
          const [totals] =
            yield* sql`SELECT COUNT(*) AS count FROM exodus_observation_events WHERE is_baseline=0`;
          NodeAssert.equal(totals.count, (rounds + 1) * worker);
          return {
            benchmark: "file-watch-fanout",
            watchers: worker,
            rounds,
            warmup: 1,
            platform: yield* HostProcess.Platform,
            arch: yield* HostProcess.Architecture,
            node: process.version,
            fixture:
              "one synthetic project, independent filters, default platform selection; disk SQLite",
            coverage:
              "write start until every subscription fact visible; includes debounce and polling",
            debounceMs,
            pollMs,
            fanoutMs: timings,
            p50Ms: queryP(timings, 0.5),
            p95Ms: queryP(timings, 0.95),
            rssBytes: {
              before: rssBefore,
              mounted: rssMounted,
              afterRounds: rssActive,
              afterStop: process.memoryUsage.rss(),
            },
            filesystem,
            peakSampledSqliteBytes,
            measuredFacts: worker * rounds,
            releasedHandles: mounted,
          };
        }).pipe(Effect.provide(ledger)),
      ),
    );
    console.log(JSON.stringify(result));
  } finally {
    process.chdir(ownedParent);
    NodeFS.rmSync(fixturePath, { recursive: true, force: true });
  }
}
