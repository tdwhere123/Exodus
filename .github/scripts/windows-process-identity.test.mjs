import * as NodeAssert from "node:assert/strict";
import * as NodeBuffer from "node:buffer";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeTest from "node:test";
import {
  attestWindowsLiveBirth,
  attestWindowsProcess,
  finishWindowsBrowserQuit,
  queryWindowsProcessIdentity,
  watchWindowsProcessExit,
  WindowsProcessQueryError,
} from "./windows-process-identity.mjs";

const identity = {
  pid: 123,
  parent: 7,
  session: 1,
  started: "123456",
  path: "C:\\fixture 名\\node.exe",
  sid: "S-1-5-21-1-2-3-1001",
};
const encoded = NodeBuffer.Buffer.from(identity.path, "utf8").toString("base64");
const response = `identity 123 123456 7 1 ${identity.sid} ${encoded}`;
const query = (value, inspectOwner = true) =>
  queryWindowsProcessIdentity(123, inspectOwner, () => value);

NodeTest.test("preserves native identity and does not turn access denial into absence", () => {
  NodeAssert.deepEqual(query(response), identity);
  NodeAssert.equal(query("absent"), undefined);
  NodeAssert.throws(
    () => query("failed open-process 5"),
    /phase=open-process category=native-query-failed code=5/,
  );
  NodeAssert.throws(
    () => query("failed owner -2147024891"),
    /phase=owner category=native-query-failed code=-2147024891/,
  );
});

NodeTest.test(
  "classifies timeouts by last native progress without logging raw process output",
  () => {
    for (const [native, phase, category, code] of [
      [{ code: "ETIMEDOUT", status: null }, "launch", "timeout", 0],
      [
        {
          code: "ETIMEDOUT",
          status: null,
          stderr: "WINDOWS_PROBE_PROGRESS parent\r\nWINDOWS_PROBE_PROGRESS owner\r\nsecret",
        },
        "owner",
        "timeout",
        0,
      ],
      [{ code: "ENOENT", status: null }, "launch", "ENOENT", 0],
      [{ status: 1 }, "launch", "exit-failed", 1],
    ]) {
      NodeAssert.throws(
        () =>
          queryWindowsProcessIdentity(123, true, () => {
            throw Object.assign(
              new Error("private-error"),
              { stderr: "private-stderr", spawnargs: ["secret"] },
              native,
            );
          }),
        (error) =>
          error instanceof WindowsProcessQueryError &&
          error.message === `phase=${phase} category=${category} code=${code}`,
      );
    }
  },
);

NodeTest.test(
  "rejects mismatched PID, missing owner, malformed path, and untrusted diagnostics",
  () => {
    for (const value of [
      "private-stdout",
      "failed secret 3",
      "birth 123 123456",
      response.replace("123", "999"),
      response.replace(identity.sid, "null"),
      response + "?",
      response.replace(" 1 ", " -1 "),
    ]) {
      NodeAssert.throws(() => query(value), {
        message: "phase=response category=invalid-identity code=0",
      });
    }
  },
);

NodeTest.test(
  "uses only a DWORD PID; death observation uses that process birth rather than querying its owner",
  () => {
    for (const pid of ["123; other", 0, 0x1_0000_0000]) {
      NodeAssert.throws(() =>
        queryWindowsProcessIdentity(pid, true, () => NodeAssert.fail("must not execute")),
      );
    }
    NodeAssert.deepEqual(
      queryWindowsProcessIdentity(123, false, (args) => {
        NodeAssert.deepEqual(args, ["123", "birth"]);
        return "birth 123 123456";
      }),
      { pid: 123, started: "123456" },
    );
    NodeAssert.equal(query("absent", false), undefined);
    NodeAssert.throws(() => query("failed birth 5", false), WindowsProcessQueryError);
  },
);

const compare = (left, right) => left === right;

NodeTest.test(
  "requires the exact Windows shell/browser/Host lineage, paths, SID, and session",
  () => {
    const cmd = { ...identity, pid: 10, parent: 9, path: "C:\\Windows\\System32\\cmd.exe" };
    const browser = {
      ...identity,
      pid: 11,
      parent: cmd.pid,
      path: "C:\\private\\installed\\Exodus.exe",
    };
    const host = { ...browser, pid: 12, parent: browser.pid };
    for (const [role, owned] of [
      ["launcher", cmd],
      ["browser", browser],
      ["host", host],
    ]) {
      NodeAssert.deepEqual(attestWindowsProcess(role, owned, owned, compare), owned);
      for (const [change, check] of [
        [{ pid: 400 }, "pid"],
        [{ parent: 400 }, "parent"],
        [{ sid: "unrelated-account" }, "sid"],
        [{ session: 0 }, "session"],
        [{ path: "a-different-image" }, "image"],
      ]) {
        NodeAssert.throws(
          () => attestWindowsProcess(role, { ...owned, ...change }, owned, compare),
          {
            message: `role=${role} check=${check}`,
          },
        );
      }
    }
    // Being a descendant of the verifier or launcher is not proof of the required parent.
    NodeAssert.throws(
      () => attestWindowsProcess("browser", { ...browser, parent: cmd.parent }, browser, compare),
      /check=parent/,
    );
    NodeAssert.throws(
      () => attestWindowsProcess("host", { ...host, parent: cmd.pid }, host, compare),
      /check=parent/,
    );
    NodeAssert.throws(
      () => attestWindowsProcess("browser", undefined, browser, compare),
      /check=observed/,
    );
    attestWindowsLiveBirth("browser", browser, { pid: browser.pid, started: browser.started });
    NodeAssert.throws(
      () => attestWindowsLiveBirth("browser", browser, { ...browser, started: "777777" }),
      /check=birth/,
    );
  },
);

// Linux can exercise the supervisor's actual subprocess/event protocol, not
// the Windows kernel handle. The native protocol is exercised on Windows CI.
function startReceiptFixture(source) {
  return (args) =>
    NodeChildProcess.spawn(process.execPath, ["-e", source, ...args], {
      stdio: ["ignore", "pipe", "ignore"],
    });
}

NodeTest.test(
  "only an armed waiter for the attested process can supply its exit status",
  async () => {
    const start = startReceiptFixture(`
    const [pid, mode, birth] = process.argv.slice(1);
    if (mode !== 'wait') process.exit(2);
    console.log('ready ' + pid + ' ' + birth);
    console.log('exited 17');
  `);
    const watcher = watchWindowsProcessExit(identity, start);
    try {
      await watcher.ready;
      NodeAssert.equal(await watcher.exited, 17);
    } finally {
      watcher.stop();
    }

    const reused = watchWindowsProcessExit(
      identity,
      startReceiptFixture(`
    console.log('failed wait-identity -2146233079');
  `),
    );
    try {
      await NodeAssert.rejects(reused.ready, /phase=wait-identity category=native-query-failed/);
      await NodeAssert.rejects(reused.exited, /phase=wait-identity category=native-query-failed/);
    } finally {
      reused.stop();
    }

    const wrongBirth = watchWindowsProcessExit(
      identity,
      startReceiptFixture(`
      console.log('ready ' + process.argv[1] + ' 9999');
      console.log('exited 0');
    `),
    );
    try {
      await NodeAssert.rejects(wrongBirth.ready, /phase=response category=invalid-identity/);
      await NodeAssert.rejects(wrongBirth.exited, /phase=response category=invalid-identity/);
    } finally {
      wrongBirth.stop();
    }
  },
);

NodeTest.test(
  "requires zero from the real browser even when its Windows wrapper exits zero",
  async () => {
    const completedLauncher = Promise.resolve([0, null]);
    await NodeAssert.rejects(
      finishWindowsBrowserQuit(Promise.resolve(5), completedLauncher, () => {
        NodeAssert.fail("must not accept a healthy wrapper before the browser exit code");
      }),
      /phase=exit-code category=exit-failed code=5/,
    );
    await finishWindowsBrowserQuit(Promise.resolve(0), completedLauncher, () => {});
  },
);

NodeTest.test("a clean browser exit does not hide a launcher that never closes", async () => {
  const stuckLauncher = new NodeEvents.EventEmitter();
  const controller = new AbortController();
  try {
    const closed = NodeEvents.once(stuckLauncher, "close", { signal: controller.signal });
    stuckLauncher.emit("exit", 0, null);
    await NodeAssert.rejects(
      finishWindowsBrowserQuit(Promise.resolve(0), closed, () => {}, 20),
      { code: "ETIMEDOUT" },
    );
  } finally {
    controller.abort();
  }
  NodeAssert.equal(stuckLauncher.listenerCount("close"), 0);
});

NodeTest.test("the wrapper exit event is not stream-close or cleanup completion", async () => {
  const launcher = new NodeEvents.EventEmitter();
  const closed = NodeEvents.once(launcher, "close");
  let completed = false;
  const waiting = Promise.withResolvers();
  const quit = finishWindowsBrowserQuit(Promise.resolve(0), closed, waiting.resolve, 2_000).then(
    () => {
      completed = true;
    },
  );
  launcher.emit("exit", 0, null);
  await waiting.promise;
  NodeAssert.equal(completed, false);
  launcher.emit("close", 0, null);
  await quit;
  NodeAssert.equal(completed, true);
});
