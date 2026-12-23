import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { assert, describe, it } from "vite-plus/test";

import {
  makeDevelopmentEnvironmentScript,
  makeDevelopmentLauncherScript,
  resolveElectronBinaryPath,
  resolveMacLauncherPaths,
  writeDevelopmentLauncherScript,
} from "./electron-launcher.mjs";

describe("electron development launcher", () => {
  it("uses captured values only as fallbacks for a live runner environment", () => {
    const environmentScript = makeDevelopmentEnvironmentScript({
      VITE_DEV_SERVER_URL: "http://127.0.0.1:8526",
      EXODUS_PORT: "16566",
      EXODUS_HOME: "/tmp/t3",
      EXODUS_OTLP_PROTOCOL: "http/protobuf",
    });

    assert.include(
      environmentScript,
      "if [ -z \"${VITE_DEV_SERVER_URL:-}\" ]; then export VITE_DEV_SERVER_URL='http://127.0.0.1:8526'; fi",
    );
    assert.include(
      environmentScript,
      "if [ -z \"${EXODUS_OTLP_PROTOCOL:-}\" ]; then export EXODUS_OTLP_PROTOCOL='http/protobuf'; fi",
    );
    assert.notInclude(environmentScript, "\nexport VITE_DEV_SERVER_URL=");
  });

  it("keeps the launcher script free of volatile environment values", () => {
    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: "/repo/node_modules/electron/Electron",
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });

    assert.include(
      script,
      "if [ -f '/repo/apps/desktop/.electron-runtime/dev-environment.sh' ]; then . '/repo/apps/desktop/.electron-runtime/dev-environment.sh'; fi",
    );
    assert.notInclude(script, "VITE_DEV_SERVER_URL");
    assert.include(
      script,
      "exec '/repo/node_modules/electron/Electron' --t3code-dev-root='/repo/apps/desktop' '/repo/apps/desktop/dist-electron/main.cjs' \"$@\"",
    );
  });

  it("repairs Electron before loading the package entrypoint", () => {
    const calls = [];
    const electronPath = resolveElectronBinaryPath({
      ensureRuntime: () => {
        calls.push("ensure");
      },
      createRequire: () => (specifier) => {
        calls.push(`require:${specifier}`);
        return "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
      },
      moduleUrl: import.meta.url,
    });

    assert.equal(
      electronPath,
      "/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
    );
    assert.deepEqual(calls, ["ensure", "require:electron"]);
  });

  it("keeps the native Electron executable name inside the branded macOS bundle", () => {
    const paths = resolveMacLauncherPaths(
      "/repo/apps/desktop/.electron-runtime/Exodus (Dev).app",
      "Exodus (Dev)",
    );

    assert.equal(paths.launcherExecutableName, "Exodus (Dev) Launcher");
    assert.equal(
      paths.launcherBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Exodus (Dev).app/Contents/MacOS/Exodus (Dev) Launcher",
    );
    assert.equal(
      paths.runtimeElectronBinaryPath,
      "/repo/apps/desktop/.electron-runtime/Exodus (Dev).app/Contents/MacOS/Electron",
    );

    const script = makeDevelopmentLauncherScript({
      electronBinaryPath: paths.runtimeElectronBinaryPath,
      mainEntryPath: "/repo/apps/desktop/dist-electron/main.cjs",
      desktopRoot: "/repo/apps/desktop",
      environmentFilePath: "/repo/apps/desktop/.electron-runtime/dev-environment.sh",
    });
    assert.include(
      script,
      "exec '/repo/apps/desktop/.electron-runtime/Exodus (Dev).app/Contents/MacOS/Electron'",
    );
    assert.notInclude(script, "node_modules/electron");
  });

  it("restores execute permissions on an unchanged launcher", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
    const launcherPath = NodePath.join(directory, "launcher");
    try {
      writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron");
      NodeFS.chmodSync(launcherPath, 0o644);

      assert.isFalse(writeDevelopmentLauncherScript(launcherPath, "/runtime/Electron"));
      assert.equal(NodeFS.statSync(launcherPath).mode & 0o777, 0o755);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });
});

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  spawnSync,
  spawn,
  ...context
}) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")} })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawnSync: spawnSync ?? (() => undefined),
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeFS: { watch: () => ({ close: () => undefined }) },
      NodeOS: { platform: () => "linux" },
      NodePath,
      desktopDir,
      resolveDevProtocolClient: () => null,
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      waitForResources: async () => undefined,
      URL,
      ...makeFakeClock(),
      process: {
        env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
        execPath: "node",
        ppid: 1,
        once: () => undefined,
        on: () => undefined,
      },
      ...context,
    },
  );
}

async function startupCleanupPattern(desktopDir) {
  let pattern;
  await runDevElectronStartup({
    desktopDir,
    spawnSync: (command, args) => {
      if (command === "pkill" && args.includes("-f")) pattern = args.at(-1);
    },
  });
  assert.isString(pattern);
  return pattern;
}

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}

it("dev supervisor stops Electron and exits once its parent process goes away", async () => {
  const clock = makeFakeClock();
  let ppid = 4242;
  const exitCodes = [];
  const appSignals = [];
  await runDevElectronStartup({
    ...clock,
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      app.pid = 5151;
      app.kill = (signal) => {
        appSignals.push(signal);
        app.emit("exit", null, signal);
      };
      return app;
    },
    process: {
      env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
      execPath: "node",
      pid: 4343,
      get ppid() {
        return ppid;
      },
      once: () => undefined,
      on: () => undefined,
      exit: (code) => {
        exitCodes.push(code);
      },
    },
  });

  await clock.advance(5_000);
  assert.deepEqual(appSignals, [], "supervisor stopped Electron while its parent was alive");

  // The launching process died without signalling us; the OS reparented the supervisor.
  ppid = 1;
  await clock.advance(5_000);

  assert.include(
    appSignals,
    "SIGTERM",
    "supervisor kept Electron running after its parent process went away",
  );
  assert.lengthOf(exitCodes, 1, "supervisor did not exit after its parent process went away");
});

it
  // oxlint-disable-next-line exodus/no-global-process-runtime -- Native pgrep is unavailable on Windows.
  .skipIf(NodeOS.platform() === "win32")
  .each([
    "/tmp/t3-feature.one/apps/desktop",
    "/tmp/t3-feature.one [two](three)+?^${four}|back\\slash*/apps/desktop",
  ])("dev cleanup matches only the literal root argument: %s", async (desktopDir) => {
  const pattern = await startupCleanupPattern(desktopDir);
  const flag = `--t3code-dev-root=${desktopDir}`;
  const argvCases = [
    [flag],
    [flag, "main.cjs"],
    [flag.replace(".one", "Xone")],
    [`${flag}-two`],
    [`prefix${flag}`],
    [`--t3code-dev-root=/other${desktopDir}`],
  ];
  const children = [];
  try {
    for (const args of argvCases) {
      const child = NodeChildProcess.spawn(
        process.execPath,
        ["-e", "process.send('ready'); setInterval(() => {}, 1000)", "--", ...args],
        { stdio: ["ignore", "ignore", "inherit", "ipc"] },
      );
      children.push(child);
      await Promise.race([
        NodeEvents.once(child, "message"),
        NodeEvents.once(child, "exit").then(() => {
          throw new Error("Fixture exited before readiness");
        }),
      ]);
    }
    // Use the native ERE engine, but never execute the launcher's signal-producing command.
    const result = NodeChildProcess.spawnSync(
      "pgrep",
      ["-P", String(process.pid), "-f", "--", pattern],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const matches = result.stdout.trim().split(/\s+/).map(Number);
    assert.sameMembers(
      matches,
      children.slice(0, 2).map((child) => child.pid),
    );
  } finally {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = NodeEvents.once(child, "exit");
        child.kill("SIGTERM");
        await exited;
      }),
    );
  }
});

// Runs the real dev supervisor with Electron replaced by an emitter the test can make exit.
async function startSupervisedSession({ platform = "linux", stopFile, writeFileSync } = {}) {
  const clock = makeFakeClock();
  const apps = [];
  const groupSignals = [];
  const syncCalls = [];
  const stopRequests = [];
  const exitCodes = [];
  const watchCallbacks = [];
  let ppid = 4242;
  await runDevElectronStartup({
    ...clock,
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      app.pid = 5151 + apps.length;
      app.kill = (signal) => {
        queueMicrotask(() => app.emit("exit", null, signal));
      };
      apps.push(app);
      return app;
    },
    spawnSync: (command, args) => {
      syncCalls.push([command, args]);
      return { status: 1, stdout: "" };
    },
    NodeFS: {
      watch: (_directory, _options, callback) => {
        watchCallbacks.push(callback);
        return { close: () => undefined };
      },
      writeFileSync: (file, contents) => {
        if (writeFileSync) return writeFileSync(file, contents);
        stopRequests.push(file);
      },
    },
    NodeOS: { platform: () => platform },
    process: {
      env: {
        VITE_DEV_SERVER_URL: "http://localhost:1234",
        ...(stopFile ? { EXODUS_DEV_DESKTOP_STOP_FILE: stopFile } : {}),
      },
      execPath: "node",
      pid: 4343,
      get ppid() {
        return ppid;
      },
      once: () => undefined,
      on: () => undefined,
      kill: (pid, signal) => {
        groupSignals.push([pid, signal]);
        return true;
      },
      exit: (code) => {
        exitCodes.push(code);
      },
    },
  });
  return {
    clock,
    apps,
    groupSignals,
    syncCalls,
    stopRequests,
    exitCodes,
    watchCallbacks,
    reparent: () => {
      ppid = 1;
    },
  };
}

const stopFile = "/tmp/exodus-dev-desktop-stop-test/stopped";

it("normal app exit (code 0) asks dev-runner to stop the dev session", async () => {
  const session = await startSupervisedSession({ stopFile });
  assert.lengthOf(session.apps, 1);

  session.apps[0].emit("exit", 0, null);
  await session.clock.advance(1_000);

  assert.deepEqual(
    session.stopRequests,
    [stopFile],
    "supervisor did not request a dev session stop",
  );
  assert.lengthOf(session.apps, 1, "supervisor restarted Electron after the user closed it");
  assert.deepEqual(
    session.groupSignals,
    [],
    "supervisor signalled the group before the grace period",
  );

  // dev-runner did not tear the session down in time: fall back to ending the process group.
  await session.clock.advance(5_000);
  assert.deepEqual(session.groupSignals, [[0, "SIGTERM"]]);
  await session.clock.advance(2_000);
  assert.deepEqual(session.groupSignals, [
    [0, "SIGTERM"],
    [0, "SIGKILL"],
  ]);
  assert.deepEqual(session.exitCodes, [0]);
  assert.lengthOf(session.apps, 1);
});

it("normal app exit without a dev-runner stop file ends the process group directly", async () => {
  const session = await startSupervisedSession();
  session.apps[0].emit("exit", 0, null);
  await session.clock.advance(100);

  assert.deepEqual(session.stopRequests, []);
  assert.deepEqual(session.groupSignals, [[0, "SIGTERM"]]);
  await session.clock.advance(3_000);
  assert.deepEqual(session.groupSignals, [
    [0, "SIGTERM"],
    [0, "SIGTERM"],
    [0, "SIGKILL"],
  ]);
  assert.deepEqual(session.exitCodes, [0]);
  assert.lengthOf(session.apps, 1);
});

it.each([
  [1, null],
  [null, "SIGKILL"],
  [75, null],
])(
  "app exit code=%s signal=%s restarts Electron and keeps the dev session",
  async (code, signal) => {
    const session = await startSupervisedSession({ stopFile });
    session.apps[0].emit("exit", code, signal);
    await session.clock.advance(5_000);

    assert.lengthOf(session.apps, 2, "supervisor did not restart Electron");
    assert.deepEqual(session.stopRequests, []);
    assert.deepEqual(session.groupSignals, []);
    assert.deepEqual(session.exitCodes, []);
  },
);

it("rebuild restart is not mistaken for the user closing the app", async () => {
  const session = await startSupervisedSession({ stopFile });
  assert.isAbove(session.watchCallbacks.length, 0);

  session.watchCallbacks[0]("change", "main.cjs");
  await session.clock.advance(5_000);

  assert.lengthOf(session.apps, 2, "supervisor did not restart Electron after a rebuild");
  assert.deepEqual(session.stopRequests, []);
  assert.deepEqual(session.groupSignals, []);
  assert.deepEqual(session.exitCodes, []);

  // The restarted app still ends the session when the user closes it.
  session.apps[1].emit("exit", 0, null);
  await session.clock.advance(1_000);
  assert.deepEqual(session.stopRequests, [stopFile]);
});

it("parent process going away still stops Electron without requesting a session stop", async () => {
  const session = await startSupervisedSession({ stopFile });
  session.reparent();
  await session.clock.advance(5_000);

  assert.deepEqual(session.exitCodes, [129]);
  assert.deepEqual(session.stopRequests, []);
});

// The fake-clock tests above cannot see an unref'd timer or a consumed signal listener. This
// runs the real supervisor in a real Node process. The sibling in that process group ignores
// SIGTERM, so only the SIGKILL fallback can end it.
async function runRealNodeStop({ withStopFile }) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-dev-electron-grace-"));
  const desktopDir = NodePath.join(root, "apps", "desktop");
  const scriptsDir = NodePath.join(desktopDir, "scripts");
  const appMarker = NodePath.join(root, "app-exited");
  const termMarker = NodePath.join(root, "sibling-sigterm");
  const readyMarker = NodePath.join(root, "sibling-ready");
  const siblingPidFile = NodePath.join(root, "sibling-pid");
  const reportPath = NodePath.join(root, "report.json");
  const stopFilePath = NodePath.join(root, "stopped");
  const supervisorPath = NodePath.join(scriptsDir, "dev-electron.mjs");
  const driverPath = NodePath.join(root, "driver.mjs");
  let driver;
  try {
    for (const directory of [
      "dist-electron",
      "dist-electron/electron",
      "dist-electron/snapShot",
      "scripts",
    ]) {
      NodeFS.mkdirSync(NodePath.join(desktopDir, directory), { recursive: true });
    }
    NodeFS.mkdirSync(NodePath.join(root, "apps", "server", "dist"), { recursive: true });
    // The desktop unit project times out at 15s, so the isolated copy shortens only the two
    // grace periods. The timers and signal listeners themselves are the production ones.
    const supervisorSource = NodeFS.readFileSync(
      new URL("./dev-electron.mjs", import.meta.url),
      "utf8",
    );
    const childGraceMs = withStopFile ? 300 : 800;
    const shortenedSource = supervisorSource
      .replace(
        "const devSessionStopGracePeriodMs = 5_000;",
        "const devSessionStopGracePeriodMs = 1_500;",
      )
      .replace(
        "const childTreeGracePeriodMs = 1_200;",
        `const childTreeGracePeriodMs = ${childGraceMs};`,
      );
    assert.include(shortenedSource, "const devSessionStopGracePeriodMs = 1_500;");
    assert.include(shortenedSource, `const childTreeGracePeriodMs = ${childGraceMs};`);
    NodeFS.writeFileSync(supervisorPath, shortenedSource);
    NodeFS.writeFileSync(NodePath.join(scriptsDir, "build-browser-secret.mjs"), "");
    NodeFS.writeFileSync(NodePath.join(scriptsDir, "build-apple-speech.mjs"), "");
    NodeFS.writeFileSync(
      NodePath.join(scriptsDir, "wait-for-resources.mjs"),
      "export async function waitForResources() {}\n",
    );
    const fakeElectron = NodePath.join(scriptsDir, "fake-electron.mjs");
    NodeFS.writeFileSync(
      fakeElectron,
      `import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
const sibling = NodeChildProcess.spawn(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    ${JSON.stringify(`import * as NodeFS from "node:fs";
process.on("SIGTERM", () => NodeFS.writeFileSync(${JSON.stringify(termMarker)}, "SIGTERM\\n"));
NodeFS.writeFileSync(${JSON.stringify(readyMarker)}, "ready\\n");
setInterval(() => {}, 1000);`)},
  ],
  { stdio: "ignore" },
);
NodeFS.writeFileSync(${JSON.stringify(siblingPidFile)}, String(sibling.pid));
sibling.unref();
const readyFile = ${JSON.stringify(readyMarker)};
const started = Date.now();
while (!NodeFS.existsSync(readyFile) && Date.now() - started < 5_000) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
NodeFS.writeFileSync(${JSON.stringify(appMarker)}, "exited\\n");
`,
    );
    NodeFS.writeFileSync(
      NodePath.join(scriptsDir, "electron-launcher.mjs"),
      `import * as NodePath from "node:path";
import * as NodeURL from "node:url";
export const desktopDir = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
export function resolveDevProtocolClient() { return null; }
export function resolveElectronLaunchCommand() {
  return { electronPath: process.execPath, args: [${JSON.stringify(fakeElectron)}] };
}
`,
    );
    // Without a stop file the first group SIGTERM is immediate, the second follows after
    // childGraceMs, and SIGKILL follows after another childGraceMs. With a stop file the
    // first group SIGTERM waits for the 1_500ms stop grace.
    const duringGraceMs = withStopFile ? 500 : childGraceMs + 300;
    const afterFallbackMs = withStopFile ? 2_600 : childGraceMs * 2 + 1_200;
    NodeFS.writeFileSync(
      driverPath,
      `import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const [supervisorScript, reportFile, appFile, termFile, siblingFile] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFile(file, timeoutMs) {
  const started = Date.now();
  while (!NodeFS.existsSync(file)) {
    if (Date.now() - started > timeoutMs) return false;
    await sleep(20);
  }
  return true;
}
function siblingAlive() {
  if (!NodeFS.existsSync(siblingFile)) return false;
  const pid = Number(NodeFS.readFileSync(siblingFile, "utf8"));
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    const stat = NodeFS.readFileSync("/proc/" + pid + "/stat", "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state !== "Z";
  } catch {
    return true;
  }
}

const supervisor = NodeChildProcess.spawn(process.execPath, [supervisorScript], {
  detached: true,
  stdio: ["ignore", "inherit", "inherit"],
});
let supervisorExit = null;
supervisor.once("exit", (code, signal) => {
  supervisorExit = { code, signal };
});

const appExited = await waitFile(appFile, 6_000);
const appExitAt = Date.now();
await sleep(${duringGraceMs});
const aliveDuringGrace = supervisorExit === null;
const siblingAliveDuringGrace = siblingAlive();
await sleep(Math.max(0, ${afterFallbackMs} - (Date.now() - appExitAt)));
const siblingSignaled = NodeFS.existsSync(termFile);
const siblingAliveAfterFallback = siblingAlive();
NodeFS.writeFileSync(
  reportFile,
  JSON.stringify({
    appExited,
    aliveDuringGrace,
    siblingAliveDuringGrace,
    siblingSignaled,
    siblingAliveAfterFallback,
    supervisorExit,
  }),
);
try { process.kill(-supervisor.pid, "SIGKILL"); } catch {}
try { process.kill(Number(NodeFS.readFileSync(siblingFile, "utf8")), "SIGKILL"); } catch {}
process.exit(0);
`,
    );

    const env = {
      ...process.env,
      VITE_DEV_SERVER_URL: "http://127.0.0.1:9",
    };
    if (withStopFile) {
      env.EXODUS_DEV_DESKTOP_STOP_FILE = stopFilePath;
    } else {
      delete env.EXODUS_DEV_DESKTOP_STOP_FILE;
    }
    driver = NodeChildProcess.spawn(
      process.execPath,
      [driverPath, supervisorPath, reportPath, appMarker, termMarker, siblingPidFile],
      {
        stdio: ["ignore", "pipe", "pipe"],
        env,
      },
    );
    let output = "";
    driver.stdout.on("data", (chunk) => {
      output += chunk;
    });
    driver.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const [code] = await NodeEvents.once(driver, "exit");
    assert.equal(code, 0, output);
    const report = JSON.parse(NodeFS.readFileSync(reportPath, "utf8"));
    return { ...report, output, stopRequested: NodeFS.existsSync(stopFilePath) };
  } finally {
    if (NodeFS.existsSync(siblingPidFile)) {
      try {
        process.kill(Number(NodeFS.readFileSync(siblingPidFile, "utf8")), "SIGKILL");
      } catch {
        // The sibling is already gone.
      }
    }
    if (driver?.pid !== undefined && driver.exitCode === null && driver.signalCode === null) {
      driver.kill("SIGKILL");
    }
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

it
  // oxlint-disable-next-line exodus/no-global-process-runtime -- POSIX process groups are the fallback under test.
  .skipIf(NodeOS.platform() === "win32")(
  "real Node keeps the supervisor alive through the stop grace period",
  async () => {
    const report = await runRealNodeStop({ withStopFile: true });
    assert.isTrue(report.appExited, `fake Electron did not exit: ${report.output}`);
    assert.isTrue(report.stopRequested, "supervisor did not request a dev session stop");
    assert.isTrue(
      report.aliveDuringGrace,
      `supervisor exited before the stop grace period ended: ${JSON.stringify(report)}`,
    );
    assert.isTrue(
      report.siblingSignaled,
      `fallback did not signal the process group after the grace period: ${JSON.stringify(report)}`,
    );
  },
);

it
  // oxlint-disable-next-line exodus/no-global-process-runtime -- POSIX process groups are the fallback under test.
  .skipIf(NodeOS.platform() === "win32")(
  "real Node reaches SIGKILL without a stop file when a group sibling ignores SIGTERM",
  async () => {
    const report = await runRealNodeStop({ withStopFile: false });
    assert.isTrue(report.appExited, `fake Electron did not exit: ${report.output}`);
    assert.isFalse(report.stopRequested, "supervisor requested a stop without a stop file");
    assert.isTrue(
      report.siblingSignaled,
      `fallback did not SIGTERM the process group: ${JSON.stringify(report)}`,
    );
    assert.isTrue(
      report.siblingAliveDuringGrace,
      `sibling did not ignore SIGTERM: ${JSON.stringify(report)}`,
    );
    assert.isTrue(
      report.aliveDuringGrace,
      `supervisor exited before the SIGKILL fallback: ${JSON.stringify(report)}`,
    );
    assert.isFalse(
      report.siblingAliveAfterFallback,
      `SIGKILL fallback did not end the SIGTERM-ignoring sibling: ${JSON.stringify(report)}`,
    );
    assert.notEqual(
      report.supervisorExit?.signal,
      "SIGTERM",
      `supervisor was killed by SIGTERM before SIGKILL: ${JSON.stringify(report)}`,
    );
  },
);
