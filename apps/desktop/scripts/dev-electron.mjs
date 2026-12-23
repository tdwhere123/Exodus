import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  desktopDir,
  resolveDevProtocolClient,
  resolveElectronLaunchCommand,
} from "./electron-launcher.mjs";
import { waitForResources } from "./wait-for-resources.mjs";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
if (!devServerUrl) {
  throw new Error("VITE_DEV_SERVER_URL is required for desktop development.");
}

const devServer = new URL(devServerUrl);
const port = Number.parseInt(devServer.port, 10);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`VITE_DEV_SERVER_URL must include an explicit port: ${devServerUrl}`);
}

const requiredFiles = [
  "dist-electron/main.cjs",
  "dist-electron/electron/WindowsForegroundFocusWorker.cjs",
  "dist-electron/preload.cjs",
  "dist-electron/snapShot/GlobalShiftShortcutWorker.cjs",
  "dist-electron/snapShot/RegionSnapShotWorker.cjs",
  "dist-electron/snapShot/SnapShotAccessibilityWorker.cjs",
  "../server/dist/bin.mjs",
];
const watchedDirectories = [
  { directory: "dist-electron", files: new Set(["main.cjs", "preload.cjs"]) },
  {
    directory: "dist-electron/electron",
    files: new Set(["WindowsForegroundFocusWorker.cjs"]),
  },
  {
    directory: "dist-electron/snapShot",
    files: new Set([
      "GlobalShiftShortcutWorker.cjs",
      "RegionSnapShotWorker.cjs",
      "SnapShotAccessibilityWorker.cjs",
    ]),
  },
  { directory: "../server/dist", files: new Set(["bin.mjs"]) },
];
const forcedShutdownTimeoutMs = 1_500;
const restartDebounceMs = 120;
const childTreeGracePeriodMs = 1_200;
const remoteDebuggingPort = process.env.EXODUS_DESKTOP_REMOTE_DEBUGGING_PORT?.trim();
// oxlint-disable-next-line exodus/no-global-process-runtime -- Standalone dev script has no Effect runtime.
const hostPlatform = NodeOS.platform();
const parentPid = process.ppid;
const parentWatchIntervalMs = 1_000;

NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-browser-secret.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-apple-speech.mjs")],
  { stdio: "inherit" },
);

await waitForResources({
  baseDir: desktopDir,
  files: requiredFiles,
  tcpHost: devServer.hostname,
  tcpPort: port,
});

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const devProtocolClient = resolveDevProtocolClient();
if (devProtocolClient) {
  childEnv.EXODUS_DESKTOP_APP_USER_MODEL_ID = devProtocolClient.appBundleId;
  childEnv.EXODUS_DESKTOP_PROTOCOL_REGISTRATION_MANAGED = "1";
}

let shuttingDown = false;
let restartTimer = null;
let currentApp = null;
let restartQueue = Promise.resolve();
const expectedExits = new WeakSet();
const watchers = [];

function killChildTreeByPid(pid, signal) {
  if (hostPlatform === "win32" || typeof pid !== "number") {
    return;
  }

  NodeChildProcess.spawnSync("pkill", [`-${signal}`, "-P", String(pid)], { stdio: "ignore" });
}

function cleanupStaleDevApps() {
  if (hostPlatform === "win32") {
    return;
  }

  const escapedDesktopDir = desktopDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  NodeChildProcess.spawnSync(
    "pkill",
    ["-f", "--", `(^| )--t3code-dev-root=${escapedDesktopDir}( |$)`],
    {
      stdio: "ignore",
    },
  );
}

function startApp() {
  if (shuttingDown || currentApp !== null) {
    return;
  }

  const electronArgs = remoteDebuggingPort
    ? [`--remote-debugging-port=${remoteDebuggingPort}`]
    : [];
  const launchArgs = devProtocolClient
    ? electronArgs
    : [...electronArgs, `--t3code-dev-root=${desktopDir}`, "dist-electron/main.cjs"];
  const electronCommand = resolveElectronLaunchCommand(launchArgs);
  const app = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
    cwd: desktopDir,
    env: childEnv,
    stdio: "inherit",
  });

  currentApp = app;

  app.once("error", () => {
    if (currentApp === app) {
      currentApp = null;
    }

    if (!shuttingDown) {
      scheduleRestart();
    }
  });

  app.once("exit", (code, signal) => {
    if (currentApp === app) {
      currentApp = null;
    }

    if (shuttingDown || expectedExits.has(app)) {
      return;
    }

    const exitedAbnormally = signal !== null || code !== 0;
    if (exitedAbnormally) {
      // Crash, or the development relaunch that exits with code 75.
      scheduleRestart();
      return;
    }

    // The user closed the app (normal exit, code 0). Nothing upstream watches this
    // supervisor, so end the whole dev session instead of lingering with Vite still
    // holding the web port.
    void stopDevSession();
  });
}

async function stopApp() {
  const app = currentApp;
  if (!app) {
    return;
  }

  currentApp = null;
  expectedExits.add(app);

  await new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      resolve();
    };

    app.once("exit", finish);
    app.kill("SIGTERM");
    killChildTreeByPid(app.pid, "TERM");
    cleanupStaleDevApps();

    setTimeout(() => {
      if (settled) {
        return;
      }

      app.kill("SIGKILL");
      killChildTreeByPid(app.pid, "KILL");
      cleanupStaleDevApps();
      finish();
    }, forcedShutdownTimeoutMs).unref();
  });
}

function scheduleRestart() {
  if (shuttingDown) {
    return;
  }

  if (restartTimer) {
    clearTimeout(restartTimer);
  }

  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartQueue = restartQueue
      .catch(() => undefined)
      .then(async () => {
        await stopApp();
        if (!shuttingDown) {
          startApp();
        }
      });
  }, restartDebounceMs);
}

function startWatchers() {
  for (const { directory, files } of watchedDirectories) {
    const watcher = NodeFS.watch(
      NodePath.join(desktopDir, directory),
      { persistent: true },
      (_eventType, filename) => {
        if (typeof filename !== "string" || !files.has(filename)) {
          return;
        }

        scheduleRestart();
      },
    );

    watchers.push(watcher);
  }
}

// dev-runner exports the path of a stop-request file for desktop dev sessions. Creating it
// asks dev-runner to tear down its process group itself and exit 0, which signalling the
// group directly cannot guarantee (a vp killed by SIGTERM makes dev-runner fail).
const desktopStopFile = process.env.EXODUS_DEV_DESKTOP_STOP_FILE?.trim();
const devSessionStopGracePeriodMs = 5_000;

function requestDevRunnerStop() {
  if (!desktopStopFile) {
    return false;
  }

  try {
    NodeFS.writeFileSync(desktopStopFile, "stopped\n");
    return true;
  } catch {
    return false;
  }
}

function signalOwnProcessGroup(signal) {
  try {
    // PID 0 addresses the caller's own process group: the detached vp group that also
    // holds `vp pack --watch` and the Vite dev server.
    process.kill(0, signal);
  } catch {
    // The group is already gone.
  }
}

function findWindowsDevRunnerPid() {
  let pid = parentPid;
  for (let depth = 0; depth < 16 && pid > 0; depth += 1) {
    const result = NodeChildProcess.spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { ConvertTo-Json -Compress -InputObject @($p.ParentProcessId, [string]$p.CommandLine) }`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const output = typeof result.stdout === "string" ? result.stdout.trim() : "";
    if (result.status !== 0 || output === "") {
      return null;
    }

    let parent;
    let command;
    try {
      [parent, command] = JSON.parse(output);
    } catch {
      return null;
    }
    if (typeof command === "string" && command.includes("dev-runner.ts")) {
      return pid;
    }
    pid = Number(parent);
  }
  return null;
}

function terminateDevSessionTree(signal) {
  if (hostPlatform !== "win32") {
    signalOwnProcessGroup(signal);
    return;
  }

  // Windows has no process groups; dev-runner tears its tree down with taskkill /T.
  const runnerPid = findWindowsDevRunnerPid();
  if (runnerPid === null) {
    console.warn(
      "[dev-electron] could not find dev-runner; leaving the dev session for manual shutdown.",
    );
    return;
  }
  NodeChildProcess.spawnSync("taskkill", ["/pid", String(runnerPid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

async function stopDevSession() {
  if (shuttingDown) return;
  shuttingDown = true;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  for (const watcher of watchers) {
    watcher.close();
  }

  const requestedCleanStop = requestDevRunnerStop();
  if (!requestedCleanStop) {
    terminateDevSessionTree("SIGTERM");
  }

  // dev-runner normally kills this process while tearing the session down.
  // Keep this timer referenced: the watchers are already closed, so an unref'd timer would let
  // Node exit at once and skip the fallback that ends the process group.
  await new Promise((resolve) => {
    setTimeout(resolve, requestedCleanStop ? devSessionStopGracePeriodMs : childTreeGracePeriodMs);
  });

  if (requestedCleanStop || hostPlatform !== "win32") {
    terminateDevSessionTree("SIGTERM");
    await new Promise((resolve) => {
      setTimeout(resolve, childTreeGracePeriodMs);
    });
    terminateDevSessionTree("SIGKILL");
  }

  process.exit(0);
}

function killChildTree(signal) {
  if (hostPlatform === "win32") {
    return;
  }

  NodeChildProcess.spawnSync("pkill", [`-${signal}`, "-P", String(process.pid)], {
    stdio: "ignore",
  });
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  for (const watcher of watchers) {
    watcher.close();
  }

  await stopApp();
  killChildTree("TERM");
  await new Promise((resolve) => {
    setTimeout(resolve, childTreeGracePeriodMs);
  });
  killChildTree("KILL");

  process.exit(exitCode);
}

startWatchers();
cleanupStaleDevApps();
startApp();

// Keep these listeners for the life of the supervisor. stopDevSession signals its own process
// group more than once, and a once() listener would be consumed by the first SIGTERM, so the
// next SIGTERM would hit Node's default action and end the supervisor before SIGKILL.
process.on("SIGINT", () => {
  void shutdown(130);
});
process.on("SIGTERM", () => {
  void shutdown(143);
});
process.on("SIGHUP", () => {
  void shutdown(129);
});
// A parent killed without forwarding a signal leaves us reparented (to a subreaper on Linux, not
// necessarily PID 1), and nothing else would ever stop the restart loop. This only notices the
// death of our direct parent, so vite.config.ts launches us without a shell in between. Windows
// never reparents, and reading process.ppid there snapshots the process table.
if (hostPlatform !== "win32") {
  setInterval(() => {
    if (process.ppid !== parentPid) {
      void shutdown(129);
    }
  }, parentWatchIntervalMs).unref();
}
