import { it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { test } from "vite-plus/test";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import { exercise, terminalPanelMissing } from "./bench-idle-memory.mjs";
import {
  committedBarrier,
  checkedOrigin,
  committedSnapshot,
  checkShippedPi,
  waitForConfiguredModel,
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
      const snapshot = {
        kind: "snapshot",
        snapshotSequence: reads + 1,
        projection: {
          thread: { id: threadId },
          runs: [{ userMessageId: "m", status: "running" }],
        },
      };
      // Only clean EOF should reconnect. The next stream stays open after the target event.
      if (reads === 1) return Stream.make(snapshot);
      const completed = (sequence, owner, userMessageId) => ({
        kind: "event",
        sequence,
        event: {
          type: "run.updated",
          payload: { threadId: owner, userMessageId, status: "completed" },
        },
      });
      return Stream.make(
        snapshot,
        completed(4, "another", "m"),
        completed(5, threadId, "other"),
        completed(6, threadId, "m"),
      ).pipe(Stream.concat(Stream.never));
    },
  };
  NodeAssert.deepEqual(await committedBarrier({ Effect, Stream, Option, client }, "ours", "m"), {
    sequence: 6,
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

it.effect("readiness waits for the configured Pi model on the existing read-only stream", () =>
  Effect.gen(function* () {
    const repo =
      process.env.EXODUS_BENCH_ROOT ??
      NodeURL.fileURLToPath(new URL("../../../../", import.meta.url));
    const { evaluateBotModelReadiness } = yield* Effect.promise(
      () =>
        import(
          NodeURL.pathToFileURL(
            NodePath.join(repo, "packages/shared/src/exodus/botModelReadiness.ts"),
          ).href
        ),
    );
    const selection = { instanceId: "fixture", model: "local/exact", effort: "off" };
    const provider = {
      instanceId: selection.instanceId,
      driver: "pi",
      enabled: true,
      installed: true,
      availability: "available",
      status: "ready",
      auth: { status: "authenticated" },
      models: [{ slug: selection.model, name: "Fixture exact" }],
    };
    const snapshot = (providers) => ({ version: 1, type: "snapshot", config: { providers } });
    const statuses = (providers) => ({
      version: 1,
      type: "providerStatuses",
      payload: { providers },
    });
    let subscriptions = 0;
    const wait = (source, timeout) =>
      waitForConfiguredModel(
        {
          Effect,
          Stream,
          Option,
          client: {
            subscribeServerConfig: (input) => {
              NodeAssert.deepEqual(input, {});
              subscriptions++;
              return source;
            },
          },
        },
        evaluateBotModelReadiness,
        selection,
        timeout,
      );
    const ignored = [
      snapshot([
        { ...provider, instanceId: "other" },
        { ...provider, models: [] },
      ]),
      statuses([{ ...provider, models: [{ slug: "local/other", name: "Other" }] }]),
      statuses([{ ...provider, enabled: false }]),
      { ...statuses([provider]), version: 2 },
      { version: 1, type: "other", config: { providers: [provider] } },
    ];
    for (const frame of ignored) {
      const ignoredExit = yield* Effect.exit(wait(Stream.make(frame)));
      NodeAssert.ok(
        Exit.isFailure(ignoredExit),
        "unrelated configurations must not unlock admission",
      );
    }
    yield* wait(Stream.make(snapshot([provider])));
    yield* wait(Stream.make(...ignored, statuses([provider])));
    const pending = yield* Effect.exit(wait(Stream.never, "5 millis")).pipe(Effect.forkChild);
    yield* TestClock.adjust("5 millis");
    const timed = yield* Fiber.join(pending);
    if (!Exit.isFailure(timed)) NodeAssert.fail("catalog wait must time out");
    NodeAssert.match(String(Cause.squash(timed.cause)), /Timeout/);
    NodeAssert.equal(subscriptions, ignored.length + 3);
  }),
);

test("terminal journey diagnoses native UI/identity failures without emitting their raw details", async () => {
  const conversations = [1, 2, 3, 4].map((id) => ({
    open: "chat-" + id,
    markerText: "reply-" + id,
  }));
  const spec = {
    conversations,
    terminals: ["first", "second"].map((id) => ({
      open: "key:Control+j",
      focus: "key:Control+j",
      closeView: "close-" + id,
    })),
    idleReady: "idle",
  };
  let metadataReads = 0;
  const native = {
    histories: conversations.map((c, i) => ({
      answer: c.markerText,
      botId: "b" + i,
      conversationId: "c" + i,
      threadId: "t" + i,
      messageId: "m" + i,
      committedSequence: 1,
      snapshotSequence: 1,
    })),
    client: { subscribeTerminalMetadata: () => metadataReads++ },
  };
  const rawFailure = Error("private simulated locator diagnostic");
  const cases = [
    { expected: "b8-terminal-visible-histories", phase: "initial", attempt: 0 },
    ...["first", "second"].flatMap((slot, i) =>
      ["route", "keyboard", "view", "surface", "live"].map((phase) => ({
        expected: `b8-terminal-${slot}-${phase}`,
        phase,
        attempt: i + 1,
      })),
    ),
    { expected: "b8-terminal-identity", phase: "identity", attempt: 2 },
  ];
  for (const { expected, phase, attempt } of cases) {
    let historyReads = 0;
    let opens = 0;
    let panelCounts = 0;
    const matches = (step, i) => phase === step && attempt === i;
    const rejectWhen = (reject) => {
      if (reject) throw rawFailure;
    };
    const timeline = {
      getByText: () => ({
        waitFor: async () => {
          historyReads++;
          rejectWhen(matches("initial", 0) || matches("route", historyReads - 4));
        },
      }),
    };
    const surface = {
      waitFor: async () => rejectWhen(matches("view", opens) || matches("surface", opens)),
      getAttribute: async () => (phase === "identity" ? "same-short-id" : "short-id-" + opens),
    };
    const panel = {
      locator: (selector) =>
        selector === "[data-terminal-surface]"
          ? surface
          : { waitFor: async () => rejectWhen(matches("live", opens)) },
      count: async () => {
        panelCounts++;
        return matches("view", opens) ? 0 : 1;
      },
    };
    const page = {
      keyboard: {
        press: async (chord) => {
          NodeAssert.equal(chord, "Control+j");
          opens++;
          rejectWhen(matches("keyboard", opens));
        },
      },
      locator: (selector) => {
        if (selector.includes("conversation-timeline")) return timeline;
        if (selector.includes("terminal-resource-view")) return panel;
        return { click: async () => {} };
      },
    };
    await NodeAssert.rejects(exercise(page, spec, native), {
      message: "Benchmark not verified",
      stage: expected,
    });
    NodeAssert.equal(panelCounts, phase === "view" || phase === "surface" ? 1 : 0);
  }
  NodeAssert.equal(metadataReads, 0);
});

test("terminal postfailure observation releases its deadline even when CDP never replies", async () => {
  let signal;
  let fire;
  const wait = (millis, fallback, options) => {
    NodeAssert.equal(millis, 350);
    NodeAssert.equal(fallback, false);
    signal = options.signal;
    return new Promise((resolve) => {
      fire = () => resolve(fallback);
    });
  };
  let counts = 0;
  const missing = terminalPanelMissing(
    {
      count: () => {
        counts++;
        return new Promise(() => {});
      },
    },
    wait,
  );
  await Promise.resolve();
  NodeAssert.equal(counts, 1);
  NodeAssert.equal(signal.aborted, false);
  fire();
  NodeAssert.equal(await missing, false);
  NodeAssert.equal(signal.aborted, true);

  NodeAssert.equal(await terminalPanelMissing({ count: async () => 0 }, wait), true);
  NodeAssert.equal(signal.aborted, true);
  NodeAssert.equal(
    await terminalPanelMissing(
      {
        count: async () => {
          throw Error("private transport diagnostic");
        },
      },
      wait,
    ),
    false,
  );
  NodeAssert.equal(signal.aborted, true);
});
