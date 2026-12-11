import { it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { test } from "vite-plus/test";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import {
  committedBarrier,
  checkedOrigin,
  committedSnapshot,
  checkShippedPi,
  withMainHistories,
} from "./idle-main-session.mjs";
import { seedFour } from "./idle-workload.mjs";

test("accepts only a literal loopback HTTP origin", () => {
  NodeAssert.equal(checkedOrigin("http://127.0.0.1:4888"), "http://127.0.0.1:4888");
  NodeAssert.equal(checkedOrigin("http://[::1]:4888/"), "http://[::1]:4888");
  for (const p of [
    "https://localhost:3",
    "http://127.0.0.1:3999/path",
    "http://example.invalid:88",
    "http://127.0.0.1:88/?x=yes",
    "http://127.0.0.1",
    "http://fixture@127.0.0.1:88",
  ])
    NodeAssert.throws(() => checkedOrigin(p));
});
test("observed completed run must match both identities and a committed sequence", () => {
  const snapshot = {
    kind: "snapshot",
    snapshotSequence: 37,
    projection: { thread: { id: "t" }, runs: [{ userMessageId: "m", status: "completed" }] },
  };
  NodeAssert.deepEqual(committedSnapshot(snapshot, "t", "m"), { sequence: 37 });
  NodeAssert.equal(committedSnapshot(snapshot, "t", "other"), null);
  NodeAssert.equal(committedSnapshot(snapshot, "other", "m"), null);
  NodeAssert.throws(() => committedSnapshot({ ...snapshot, snapshotSequence: 0 }, "t", "m"));
  const run = snapshot.projection.runs[0];
  for (const s of ["waiting", "running", "starting", "queued"]) {
    run.status = s;
    NodeAssert.equal(committedSnapshot(snapshot, "t", "m"), null);
  }
  for (const s of ["cancelled", "rolled_back", "interrupted", "failed"]) {
    run.status = s;
    NodeAssert.throws(() => committedSnapshot(snapshot, "t", "m"));
  }
});
test("without the recorder's existing owned desktop no fixture or client is created", async () => {
  let used = false;
  await NodeAssert.rejects(
    withMainHistories(
      {
        verifyOwnedHost: () => {
          throw Error("fixture detail not for reports");
        },
      },
      () => {
        used = true;
      },
    ),
    { message: "Benchmark not verified", stage: "b8-owner", fixtureRequests: 0 },
  );
  NodeAssert.equal(used, false);
});
test("resolve an import-only Pi from the server entry and check version and all pinned bytes", async () => {
  const home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "check-main-"));
  try {
    const app = NodePath.join(home, "resources", "app"),
      entry = NodePath.join(app, "apps/server/dist/bin.mjs");
    const pkg = NodePath.join(app, "apps/server/node_modules/synthetic-pi"),
      bundle = NodePath.join(pkg, "dist/bundle");
    await NodeFSP.mkdir(bundle, { recursive: true });
    await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
    await NodeFSP.writeFile(entry, "");
    await NodeFSP.writeFile(NodePath.join(bundle, "rpc-entry.js"), "");
    const writeVersion = (v) =>
      NodeFSP.writeFile(
        NodePath.join(pkg, "package.json"),
        JSON.stringify({
          name: "synthetic-pi",
          version: v,
          exports: { "./rpc-entry": { import: "./dist/bundle/rpc-entry.js" } },
        }),
      );
    await writeVersion("1.8.0");
    const h = (x) => NodeCrypto.createHash("sha256").update(x).digest("hex");
    const a = {
      package: "synthetic-pi",
      executableSubpath: "dist/bundle/cli.js",
      sha256: h("wrapper"),
      executionGuardInputs: {},
    };
    await NodeFSP.writeFile(NodePath.join(bundle, "cli.js"), "wrapper");
    for (const part of ["runtime.js", "core.js", "driver.js", "protocol.js"]) {
      await NodeFSP.writeFile(NodePath.join(bundle, part), part);
      a.executionGuardInputs[part] = h(part);
    }
    const check = () =>
      NodeChildProcess.spawnSync(
        process.execPath,
        [
          "--experimental-import-meta-resolve",
          "--input-type=module",
          "-e",
          checkShippedPi,
          entry,
          app,
          "1.8.0",
          JSON.stringify(a),
        ],
        { cwd: home, env: { HOME: home }, stdio: "ignore", timeout: 4000 },
      ).status;
    NodeAssert.equal(check(), 0);
    await writeVersion("1.7.0");
    NodeAssert.equal(check(), 3);
    await writeVersion("1.8.0");
    await NodeFSP.writeFile(NodePath.join(bundle, "driver.js"), "different");
    NodeAssert.equal(check(), 4);
  } finally {
    await NodeFSP.rm(home, { recursive: true, force: true });
  }
});

test("normal RPC stream waits for the exact new Main and its committed reply once, without dispatching", async () => {
  const repo =
    process.env.EXODUS_BENCH_ROOT ??
    NodeURL.fileURLToPath(new URL("../../../../", import.meta.url));
  const req = NodeModule.createRequire(NodePath.join(repo, "apps/server/package.json"));
  const [Effect, Stream, Option] = await Promise.all(
    ["effect/Effect", "effect/Stream", "effect/Option"].map(
      (id) => import(NodeURL.pathToFileURL(req.resolve(id)).href),
    ),
  );
  let reads = 0;
  const client = {
    "orchestration.subscribeShell": () =>
      Stream.fromIterable([
        { kind: "snapshot", snapshot: { threads: [{ id: "another" }] } },
        { kind: "thread.updated", thread: { id: "ours" } },
      ]),
    "orchestration.subscribeThread": ({ threadId }) => {
      reads++;
      return Stream.make({
        kind: "snapshot",
        snapshotSequence: reads + 1,
        projection: {
          thread: { id: threadId },
          runs: [{ userMessageId: "m", status: reads === 1 ? "running" : "completed" }],
        },
      });
    },
  };
  NodeAssert.deepEqual(await committedBarrier({ Effect, Stream, Option, client }, "ours", "m"), {
    sequence: 3,
  });
  NodeAssert.equal(reads, 2);
  client["orchestration.subscribeThread"] = () => {
    reads++;
    return Stream.fail(new Error("denied fixture"));
  };
  await NodeAssert.rejects(committedBarrier({ Effect, Stream, Option, client }, "ours", "m"));
  NodeAssert.equal(reads, 3);
});

it.effect("Main seed reports only the typed model-unavailable admission rejection", () =>
  Effect.gen(function* () {
    const readiness = { _tag: "model_readiness", reason: "model_unavailable" };
    const valid = { _tag: "configuration_unavailable", detail: readiness };
    const generic = "b8-history-send";
    for (const [reject, error, expected] of [
      ["main.send", valid, "b8-history-send-model-unavailable"],
      ["main.send", { _tag: valid._tag, reason: readiness.reason }, generic],
      ["main.send", { ...valid, detail: { ...readiness, _tag: "other" } }, generic],
      [
        "main.send",
        { ...valid, detail: { ...readiness, reason: "provider_unavailable" } },
        generic,
      ],
      ["main.send", { ...valid, detail: null }, generic],
      ["main.send", { ...valid, _tag: "other" }, generic],
      ["bot.create", valid, "b8-history-create"],
    ]) {
      const calls = [];
      const stages = [];
      const client = {
        "exodus.command.dispatch": ({ command }) => {
          calls.push(command);
          const outcome =
            command === reject
              ? { kind: "error", error }
              : {
                  kind: "success",
                  value: { bot: { botId: "bot" }, mainConversation: { conversationId: "main" } },
                };
          return Effect.succeed({ command, outcome });
        },
      };
      const rejected = yield* Effect.exit(
        seedFour(
          Effect,
          null,
          null,
          client,
          {},
          () => NodeAssert.fail("rejected fixture cannot read committed history"),
          (stage) => stages.push(stage),
        ),
      );
      if (!Exit.isFailure(rejected)) NodeAssert.fail("the rejected command must fail closed");
      NodeAssert.match(String(Cause.squash(rejected.cause)), new RegExp(reject + " failed"));
      NodeAssert.deepEqual(
        calls,
        reject === "bot.create" ? ["bot.create"] : ["bot.create", "main.send"],
      );
      NodeAssert.equal(stages.at(-1), expected);
    }
  }),
);
