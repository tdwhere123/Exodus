import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import { test } from "vite-plus/test";
import {
  atStage,
  noteTerminalExit,
  ownedWorkloadFailure,
} from "../desktop-startup/bench-startup-options.mjs";
import {
  capturePair,
  confirmExit,
  observeTerminalCloseSockets,
  terminalFeed,
} from "./idle-terminal-witness.mjs";
const host = { pid: 5, start: "100" };
const targets = [
  { threadId: "a", terminalId: "term-a" },
  { threadId: "b", terminalId: "term-b" },
];
const snapshot = () => ({
  type: "snapshot",
  terminals: targets.map((t, i) => ({ ...t, status: "running", pid: 10 + i })),
});
const kernel = () =>
  new Map([
    [5, { ppid: 1, tty: 0, start: "100", state: "S" }],
    [10, { ppid: 5, tty: 1, start: "200", state: "S" }],
    [11, { ppid: 5, tty: 2, start: "300", state: "S" }],
  ]);
const view = (state) => async (pid) => state.get(pid) ?? null;
const remove = () => ({ type: "remove", ...targets[1] });

test("both exact native identities present; each exit observed while the host persists", async () => {
  const k = kernel(),
    read = view(k);
  const [a, b] = await capturePair(host, targets, snapshot(), read);
  k.delete(b.pid);
  await confirmExit(host, b, remove(), a, read);
  k.set(a.pid, { ...k.get(a.pid), start: "450" }); // Original PID has been reused; do not signal or inspect its command.
  await confirmExit(
    host,
    a,
    { type: "upsert", terminal: { ...targets[0], status: "exited" } },
    null,
    read,
  );
});
test("stale, unbound, duplicated, non-PTY and unauthorized snapshots fail", async () => {
  for (const mutation of [
    (f) => f.terminals.reverse().pop(),
    (f) => (f.terminals[0].threadId = "wrong"),
    (f) => (f.terminals[1].pid = 10),
    (f) => (f.terminals[0].status = "exited"),
    (_, k) => (k.get(11).tty = 1),
    (_, k) => (k.get(11).tty = 0),
    (_, k) => (k.get(5).start = "101"),
    (_, k) => (k.get(11).ppid = 1),
    (_, k) => (k.get(11).state = "Z"),
  ]) {
    const f = snapshot(),
      k = kernel();
    mutation(f, k);
    await NodeAssert.rejects(capturePair(host, targets, f, view(k)));
  }
  await NodeAssert.rejects(capturePair(host, targets, null, view(kernel())), /metadata/);
  await NodeAssert.rejects(
    capturePair(host, targets, snapshot(), async () => {
      throw Error("unreadable");
    }),
    /unreadable/,
  );
});
test("identity swap mid-scan cannot become simultaneous proof", async () => {
  const k = kernel();
  let times = 0;
  await NodeAssert.rejects(
    capturePair(host, targets, snapshot(), async (pid) => {
      if (pid === 10 && ++times === 3) return null;
      return { ...k.get(pid) };
    }),
    /overlapping/,
  );
});
test("closed tab, late unrelated receipt, surviving PID, lost host or lost neighbor cannot prove exit", async () => {
  const k = kernel(),
    read = view(k);
  const [a, b] = await capturePair(host, targets, snapshot(), read);
  await NodeAssert.rejects(confirmExit(host, b, remove(), a, read), /still present/);
  k.delete(b.pid);
  for (const e of [
    null,
    { type: "remove", ...targets[0] },
    { type: "upsert", terminal: { ...targets[1], status: "running" } },
  ])
    await NodeAssert.rejects(confirmExit(host, b, e, a, read), /exit receipt/);
  k.delete(a.pid);
  await NodeAssert.rejects(confirmExit(host, b, remove(), a, read), /disappeared/);
  k.delete(host.pid);
  await NodeAssert.rejects(confirmExit(host, b, remove(), null, read), /Host lost/);
});
test("only same host process and four independently persisted matching Main replies qualify", async () => {
  const { requireMainReceipts, requireOwnedHost, waitForOriginalExit } =
    await import("./idle-terminal-witness.mjs");
  const k = kernel(),
    read = view(k);
  await requireOwnedHost(host, { pid: 10, start: "200" }, read);
  await NodeAssert.rejects(requireOwnedHost(host, { pid: 10, start: "wrong" }, read));
  await waitForOriginalExit(11, "old", read);
  await NodeAssert.rejects(waitForOriginalExit(11, "300", read, AbortSignal.abort()));
  const mk = () =>
    [0, 1, 2, 3].map((i) => ({
      answer: "reply" + i,
      botId: "b" + i,
      threadId: "t" + i,
      messageId: "m" + i,
      conversationId: "c" + i,
      committedSequence: 1,
      snapshotSequence: 2,
    }));
  const spec = { conversations: mk().map((r) => ({ markerText: r.answer })) };
  requireMainReceipts(spec, mk());
  for (const field of [
    "threadId",
    "botId",
    "messageId",
    "conversationId",
    "answer",
    "snapshotSequence",
  ]) {
    const rows = mk();
    rows[2][field] = field === "snapshotSequence" ? 0 : rows[0][field];
    NodeAssert.throws(() => requireMainReceipts(spec, rows));
  }
});
test("private runtime metadata is stable, local, and exactly owned; no connecting in this test", async (t) => {
  const { packagedHostContext } = await import("./idle-owned-host.mjs");
  const F = await import("node:fs/promises"),
    P = await import("node:path"),
    O = await import("node:os");
  const profile = await F.mkdtemp(P.join(O.tmpdir(), "idle-host-test-"));
  t.onTestFinished(() => F.rm(profile, { recursive: true, force: true }));
  const home = P.join(profile, "home", ".exodus"),
    dir = P.join(home, "userdata"),
    f = P.join(dir, "server-runtime.json");
  await F.mkdir(dir, { recursive: true });
  const base = { origin: "http://127.0.0.1:8099", port: 8099, pid: 10, ownerId: "fixture" };
  const write = (obj) => F.writeFile(f, JSON.stringify({ ...base, ...obj }));
  await write({});
  const read = view(kernel());
  const h = await packagedHostContext({ profile, env: { EXODUS_HOME: home } }, ".", host, read);
  NodeAssert.deepEqual(await h.verifyOwnedHost(), { pid: 10, start: "200" });
  NodeAssert.equal(h.origin, base.origin);
  for (const value of [
    { ownerId: "other" },
    { pid: 11 },
    { origin: "http://192.0.2.1:8099" },
    { port: 8002 },
    { origin: "http://127.0.0.1:8099/?hint=not-allowed" },
  ]) {
    await write(value);
    await NodeAssert.rejects(h.verifyOwnedHost());
  }
  await F.rename(f, f + ".owned");
  await F.symlink(f + ".owned", f);
  await NodeAssert.rejects(h.verifyOwnedHost(), /metadata path/);
});

test("close RPC observation fences selected app page, same owner and exact synthetic target", () => {
  const make = (url) => Object.assign(new NodeEvents.EventEmitter(), { url: () => url });
  const origin = "http://127.0.0.1:14890";
  const page = make("exodus://app/");
  const decoy = make("exodus://app/other");
  const wrongRenderer = make(origin + "/");
  const otherOwner = make("ws://127.0.0.1:14890/ws");
  const socket = make("ws://127.0.0.1:14890/ws?private=never-logged");
  const sibling = make("ws://127.0.0.1:14890/ws");
  const foreign = make("ws://127.0.0.1:14891/ws");
  const path = make("ws://127.0.0.1:14890/other");
  const context = Object.assign(new NodeEvents.EventEmitter(), {
    pages: () => [page, decoy, wrongRenderer],
  });
  const watch = observeTerminalCloseSockets(context);
  const target = { threadId: "secret-thread", terminalId: "secret-terminal" };
  const wire = (ws, event, frame) => ws.emit(event, { payload: JSON.stringify(frame) });
  const call = { _tag: "Request", tag: "terminal.close", id: 7, payload: target };
  const exit = { _tag: "Exit", requestId: "7", exit: { _tag: "Success", value: "secret-reply" } };
  decoy.emit("websocket", sibling);
  wrongRenderer.emit("websocket", otherOwner);
  page.emit("websocket", foreign);
  page.emit("websocket", path);
  watch.arm(page, origin, target);
  for (const ignored of [sibling, foreign, path, otherOwner]) wire(ignored, "framesent", call);
  NodeAssert.equal(watch.receipt().socketsObserved, 0);
  NodeAssert.equal(watch.receipt().matching, 0);
  page.emit("websocket", socket);
  wire(socket, "framesent", { ...call, payload: { ...target, terminalId: "different" } });
  wire(socket, "framesent", [{ ...call, tag: "terminal.attach" }, call]);
  wire(sibling, "framereceived", exit);
  wire(foreign, "framereceived", exit);
  NodeAssert.equal(watch.receipt().success, 0);
  wire(socket, "framereceived", exit);
  wire(socket, "framesent", { ...call, id: 8 });
  wire(socket, "framereceived", {
    ...exit,
    requestId: "8",
    exit: {
      _tag: "Failure",
      cause: [
        { _tag: "Fail", error: { _tag: "EnvironmentAuthorizationError", secret: "never-logged" } },
      ],
    },
  });
  socket.emit("close");
  NodeAssert.deepEqual(watch.receipt(), {
    socketsObserved: 1,
    socketClosed: true,
    matching: 2,
    other: 1,
    success: 1,
    denied: 1,
    rejected: 0,
  });
  watch.disarm();
  // A subsequent attempt failing before its click cannot reuse the old receipt.
  wire(socket, "framereceived", exit);
  NodeAssert.equal(watch.receipt(), null);
  watch.dispose();
  watch.dispose();
  NodeAssert.equal(context.listenerCount("page"), 0);
  NodeAssert.equal(page.listenerCount("websocket"), 0);
  NodeAssert.equal(socket.listenerCount("framesent"), 0);
  NodeAssert.equal(watch.receipt(), null);
});

test("failure witness carries public enums and bounded counts only through workload wrapping", async () => {
  try {
    await atStage("b8-terminal-exit-b-frame", () => {
      throw Error("private path");
    });
  } catch (error) {
    noteTerminalExit(
      error,
      {
        snapshot: true,
        click: true,
        remainingMs: 7000,
        outcome: "private payload",
        otherFrames: 90,
      },
      {
        socketsObserved: 1,
        socketClosed: false,
        matching: 1,
        other: 0,
        success: 1,
        denied: 0,
        rejected: 0,
        extra: "private request id",
      },
    );
    const safe = ownedWorkloadFailure("b8-native-workload", 4, error);
    NodeAssert.equal(safe.stage, "b8-terminal-exit-b-frame");
    NodeAssert.equal(safe.fixtureRequests, 4);
    NodeAssert.deepEqual(safe.terminalExit, {
      snapshot: true,
      click: true,
      remainingMs: 7000,
      otherFrames: null,
      outcome: "unavailable",
      rpc: {
        socketsObserved: 1,
        socketClosed: false,
        matching: 1,
        other: 0,
        success: 1,
        denied: 0,
        rejected: 0,
      },
    });
    NodeAssert.ok(!JSON.stringify(safe).includes("private"));
  }
});

test("terminal exit stages distinguish the fenced snapshot, UI click and typed receipt", async () => {
  const target = { ...targets[1], pid: 11 };
  const current = { ...snapshot(), managerId: "current" };
  const opaqueError = "do not log paths, results or identities";
  const step = (name, operation) => atStage(() => "b8-terminal-exit-b-" + name(), operation);
  const feed = (frames) =>
    terminalFeed({
      client: { subscribeTerminalMetadata: () => frames },
      Effect: {
        promise: (run) => run,
        timeout: (timeout) => (run) => {
          NodeAssert.equal(timeout, "8 seconds");
          return run;
        },
        runPromise: (run) => run(),
      },
      Stream: {
        tap: (observe) => observe,
        filter: (accept) => accept,
        runHead: () => {},
      },
    });
  const source = (values) => ({
    pipe: (observe, accept) => ({
      pipe: (_head, timeout) =>
        timeout(async () => {
          for (const value of values) {
            await observe(value)();
            if (accept(value)) return { _tag: "Some", value };
          }
          return { _tag: "None" };
        }),
    }),
  });

  let clicks = 0;
  const click = async () => {
    clicks += 1;
  };
  const failsAt = (phase) => (error) => {
    NodeAssert.equal(error.stage, "b8-terminal-exit-b-" + phase);
    NodeAssert.equal(error.message, "Benchmark not verified");
    return true;
  };
  for (const stale of [
    { ...current, managerId: "other" },
    { ...current, terminals: [current.terminals[0], { ...target, pid: 12, status: "running" }] },
    { ...current, terminals: [current.terminals[0], { ...target, status: "exited" }] },
  ]) {
    await NodeAssert.rejects(
      feed(source([stale, remove()])).waitForExit("current", target, click, step),
      failsAt("snapshot"),
    );
  }
  NodeAssert.equal(clicks, 0);
  await NodeAssert.rejects(
    feed(source([current, remove()])).waitForExit(
      "current",
      target,
      async () => {
        throw Error(opaqueError);
      },
      step,
    ),
    failsAt("click"),
  );
  const staleRemove = { type: "remove", ...targets[0] };
  const endEvidence = {};
  const secondEvidence = {};
  await NodeAssert.rejects(
    feed(source([remove(), current, staleRemove])).waitForExit(
      "current",
      target,
      click,
      step,
      endEvidence,
    ),
    failsAt("frame"),
  );
  NodeAssert.equal(endEvidence.outcome, "stream_end");
  NodeAssert.equal(endEvidence.otherFrames, 1);
  NodeAssert.equal(endEvidence.click, true);
  NodeAssert.ok(endEvidence.remainingMs >= 0 && endEvidence.remainingMs <= 8000);
  await NodeAssert.rejects(
    feed(source([current, current, remove()])).waitForExit(
      "current",
      target,
      click,
      step,
      secondEvidence,
    ),
    failsAt("frame"),
  );
  NodeAssert.equal(secondEvidence.outcome, "second_snapshot");
  NodeAssert.deepEqual(
    await feed(source([remove(), current, staleRemove, remove()])).waitForExit(
      "current",
      target,
      click,
      step,
    ),
    remove(),
  );
  NodeAssert.equal(clicks, 3);
});
test("native CLI rejects unsupervised or incomplete workload before attempting launch", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const recorder = fileURLToPath(
    new URL("../desktop-startup/bench-idle-memory.mjs", import.meta.url),
  );
  for (const argv of [
    ["--mode", "server"],
    ["--mode", "desktop", "--workload", "does-not-exist", "--executable", "does-not-exist"],
  ]) {
    const result = spawnSync(process.execPath, [recorder, "--native-workload", ...argv], {
      env: { ...process.env, EXODUS_BENCH_SUPERVISOR_PID: "" },
      encoding: "utf8",
      timeout: 8000,
    });
    NodeAssert.equal(result.status, 1);
    const resultFrame = JSON.parse(result.stdout);
    NodeAssert.equal(resultFrame.status, "not_verified");
    NodeAssert.equal(resultFrame.failureStage, "workload-preflight");
    NodeAssert.equal(result.stderr.trim(), "desktop-bench:failed:workload-preflight");
    NodeAssert.deepEqual(resultFrame.samples, []);
  }
});
