import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { BindingId, ThreadId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Layer from "effect/Layer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as SqlClient from "effect/sql/SqlClient";

import * as Metrics from "../../../src/host/diagnostics/LocalPiProcessResources.ts";
import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";

const root = (pid: number, name = "a", bindingGeneration = 1) => ({
  pid,
  threadId: ThreadId.make(`thread-${name}`),
  bindingId: BindingId.make(`binding-${name}`),
  bindingGeneration,
  isLive: Effect.succeed(true),
});

function procStat(pid: number, parent: number, ticks: number, start: number) {
  return `${pid} (Pi (worker) ) S ${parent} 0 0 0 0 0 0 0 0 0 ${ticks} 2 0 0 0 0 0 0 ${start} 0`;
}

const fixture = () =>
  Effect.gen(function* () {
    const observed = {
      atMs: 1_000,
      start: 1001,
      parent: 2,
      ticks: 200,
      rss: "VmRSS:\t  30 kB\n",
      afterRss: () => {},
    };
    const owner = {
      botId: "Bot A",
      version: 1,
      currentVersion: 1,
      memberRevision: null,
    };
    let present = true;
    const hit = { readStatus: 0 };
    const registry = yield* Metrics.makeLocalPiProcessResources({
      parentPid: 2,
      bootId: "local-boot",
      readStats: (pid) =>
        Effect.sync(() => procStat(pid, observed.parent, observed.ticks, observed.start)),
      readStatus: () =>
        Effect.sync(() => {
          hit.readStatus++;
          observed.afterRss();
          return observed.rss;
        }),
      clockTicksPerSecond: Effect.succeed(100),
      nowMs: Effect.sync(() => observed.atMs),
      resolveOwner: (requested) =>
        Effect.sync(() =>
          present && requested.bindingId === root(16).bindingId ? { ...owner } : undefined,
        ),
    });
    return {
      observed,
      registry,
      hit,
      owner,
      remove: () => {
        present = false;
      },
    };
  });

describe("local dedicated Pi process resources", () => {
  it.effect("never guesses CPU before a delta; keeps a measured zero distinct from unknown", () =>
    Effect.gen(function* () {
      const { registry, observed } = yield* fixture();
      const release = yield* registry.acquire(root(16));
      expect(yield* registry.read).toEqual([
        { botId: "Bot A", pid: 16, cpuPercent: null, rssBytes: 30_720 },
      ]);
      observed.atMs += 200;
      observed.ticks += 5;
      expect(yield* registry.read).toEqual([
        { botId: "Bot A", pid: 16, cpuPercent: 25, rssBytes: 30_720 },
      ]);
      observed.atMs += 250;
      observed.rss = "No attributable RSS";
      expect(yield* registry.read).toEqual([
        { botId: "Bot A", pid: 16, cpuPercent: 0, rssBytes: null },
      ]);
      yield* release;
      expect(yield* registry.read).toEqual([]);
    }),
  );

  it.effect(
    "drops a replacement process even in the same coarse second and preserves a newer lease",
    () =>
      Effect.gen(function* () {
        const { registry, observed, hit } = yield* fixture();
        const releaseOld = yield* registry.acquire(root(16));
        observed.start = 1002;
        expect(yield* registry.read).toEqual([]);
        expect(hit.readStatus).toBe(0);
        const releaseNew = yield* registry.acquire(root(16));
        yield* releaseOld;
        expect(yield* registry.read).toMatchObject([{ pid: 16, cpuPercent: null }]);
        observed.afterRss = () => {
          observed.start = 1003;
        };
        expect(yield* registry.read).toEqual([]);
        yield* releaseNew;
      }),
  );

  it.effect(
    "does not read unrelated or unknown owner RSS and rejects binding changes during a sample",
    () =>
      Effect.gen(function* () {
        const { registry, observed, hit, owner, remove } = yield* fixture();
        const unrelated = yield* registry.acquire(root(16, "unrelated"));
        expect(yield* registry.read).toEqual([]);
        expect(hit.readStatus).toBe(0);
        yield* unrelated;
        observed.start++;
        const body = yield* registry.acquire(root(16));
        observed.afterRss = () => {
          owner.currentVersion++;
        };
        expect(yield* registry.read).toEqual([]);
        observed.afterRss = () => {};
        expect(yield* registry.read).toMatchObject([{ pid: 16, cpuPercent: null }]);
        remove();
        expect(yield* registry.read).toEqual([]);
        yield* body;
      }),
  );

  it.effect(
    "suppresses ambiguous shared roots and overlapping active connections for the same binding",
    () =>
      Effect.gen(function* () {
        const { registry } = yield* fixture();
        const a = yield* registry.acquire(root(16));
        const b = yield* registry.acquire(root(16));
        expect(yield* registry.read).toEqual([]);
        yield* a;
        yield* a;
        expect(yield* registry.read).toEqual([]);
        yield* b;
        const again = yield* registry.acquire(root(16));
        const differentProcess = yield* registry.acquire(root(17));
        expect(yield* registry.read).toEqual([]);
        yield* differentProcess;
        expect(yield* registry.read).toMatchObject([{ pid: 16, cpuPercent: null }]);
        yield* again;
      }),
  );

  it.effect("does not retain a sample after the actual spawn handle has exited", () =>
    Effect.gen(function* () {
      const { registry, observed } = yield* fixture();
      let live = true;
      const release = yield* registry.acquire({ ...root(16), isLive: Effect.sync(() => live) });
      observed.afterRss = () => {
        live = false;
      };
      expect(yield* registry.read).toEqual([]);
      yield* release;
    }),
  );

  it.effect("rejects non-owned processes even if their PID is provided internally", () =>
    Effect.gen(function* () {
      const { registry, observed, hit } = yield* fixture();
      observed.parent = 101;
      const release = yield* registry.acquire(root(16));
      yield* release;
      expect(yield* registry.read).toEqual([]);
      expect(hit.readStatus).toBe(0);
    }),
  );

  it.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "measures actual resident and CPU activity of a controlled local child",
    async () => {
      const layer = Metrics.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
        Layer.provideMerge(NodeServices.layer),
      );
      return Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const now = "2026-12-07T00:00:00.000Z";
        yield* sql`INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, version, created_at, updated_at)
          VALUES ('bot-a', 'Bot A', 'green', 'active', 1, ${now}, ${now})`;
        yield* sql`INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
          VALUES ('c', 'main', 'bot-a', 1, ${now}, ${now})`;
        yield* sql`INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id, status, version, created_at, updated_at
        ) VALUES ('binding-a', 'c', 'bot-a', 'bot_main', 1, '/tmp', 'thread-a', 'valid', 1, ${now}, ${now})`;
        yield* sql`INSERT INTO exodus_current_bindings (
          binding_id, conversation_id, bot_id, binding_kind, version, updated_at
        ) VALUES ('binding-a', 'c', 'bot-a', 'bot_main', 1, ${now})`;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [
              "-e",
              "process.stdin.once('data',()=>{const start=process.threadCpuUsage();let spent;do{require('node:crypto').pbkdf2Sync('fixture','cost',20000,32,'sha256');spent=process.threadCpuUsage(start)}while(spent.user+spent.system<150000);process.stdout.write('sampled\\n')});setInterval(()=>{},60000);",
            ],
            { stdin: "pipe", stdout: "pipe", stderr: "ignore" },
          ),
        );
        const resources = yield* Metrics.LocalPiProcessResources;
        const pid = Number(child.pid);
        const wrong = yield* resources.acquire({
          ...root(pid, "a", 2),
          isLive: child.isRunning.pipe(Effect.orElseSucceed(() => false)),
        });
        expect(yield* resources.read).toEqual([]);
        yield* wrong;
        const release = yield* resources.acquire({
          ...root(pid),
          isLive: child.isRunning.pipe(Effect.orElseSucceed(() => false)),
        });
        const [first] = yield* resources.read;
        expect(first).toMatchObject({ pid, botId: "bot-a", cpuPercent: null });
        expect(first!.rssBytes).toBeGreaterThan(0);
        // Take the second real sample only after the measured child finishes CPU work.
        yield* Stream.make(new TextEncoder().encode("sample\n")).pipe(Stream.run(child.stdin));
        const signal = yield* child.stdout.pipe(Stream.runHead, Effect.timeout("5 seconds"));
        expect(new TextDecoder().decode(Option.getOrThrow(signal))).toContain("sampled");
        const [second] = yield* resources.read;
        expect(second!.cpuPercent).toBeGreaterThan(0);
        yield* sql`UPDATE exodus_execution_bindings SET environment_id = 'remote-fixture'`;
        expect(yield* resources.read).toEqual([]);
        yield* sql`UPDATE exodus_execution_bindings SET environment_id = 'local', project_id = 'restricted'`;
        expect(yield* resources.read).toEqual([]);
        yield* release;
      }).pipe(Effect.scoped, Effect.provide(layer), Effect.runPromise);
    },
  );
});
