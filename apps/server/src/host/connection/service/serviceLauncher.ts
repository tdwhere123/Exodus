// @effect-diagnostics nodeBuiltinImport:off
// @effect-diagnostics globalTimers:off
// The launcher must survive unloadable server versions; use Node built-ins without Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
export { databaseBackupBlocker, type BackupSpaceProbe } from "./serviceLauncherBackup.ts";
import {
  parseServiceState,
  SERVICE_STATE_FILE,
  SERVICE_UNIT_ENV,
} from "./launcher/serviceProtocol.ts";
import {
  boundServiceLog,
  type LauncherOptions,
  readServiceEnvironment,
  SERVICE_LOG_CHECK_INTERVAL_MS,
  serviceLauncherLockPath,
  serviceLogPath,
  serviceTaskName,
  serviceUnitFromEnvironment,
} from "./serviceLauncherFiles.ts";
import { Launcher } from "./serviceLauncherProcess.ts";

export {
  registerServiceTask,
  readServiceEnvironment,
  readServiceState,
  writeServiceState,
  serviceTaskName,
  serviceLauncherLockPath,
  serviceLauncherIsRunning,
  serviceLauncherIsServing,
  stateDirOwned,
  waitForServiceLauncherExit,
  type ServiceUnit,
  type LauncherOptions,
} from "./serviceLauncherFiles.ts";
export { Launcher } from "./serviceLauncherProcess.ts";

export async function main(options: LauncherOptions = {}): Promise<void> {
  const baseDir = options.baseDir ?? process.env.EXODUS_HOME;
  if (baseDir === undefined || baseDir.trim() === "") {
    throw new Error("EXODUS_HOME is required by the Exodus service launcher.");
  }
  const output =
    options.logFile === undefined ? undefined : NodeFS.openSync(options.logFile, "a", 0o600);
  // oxlint-disable-next-line exodus/no-global-process-runtime -- Standalone launcher has no Effect runtime.
  const windows = process.platform === "win32";
  let logTimer: NodeJS.Timeout | undefined;
  // A failed stderr write (ENOSPC on a redirected log) is emitted asynchronously; without a listener it is fatal.
  process.stderr.on("error", () => undefined);
  try {
    // What the service manager started the launcher with. It locates the unit; service.env
    // changes only what the server gets.
    const managerEnvironment = {
      ...process.env,
      EXODUS_HOME: baseDir,
      ...(options.serviceUnit === undefined ? {} : { [SERVICE_UNIT_ENV]: options.serviceUnit }),
    };
    const environment = await readServiceEnvironment(baseDir, managerEnvironment);
    const statePath = NodePath.join(baseDir, "runtime", SERVICE_STATE_FILE);
    const contents = await NodeFSP.readFile(statePath, "utf8");
    const state = parseServiceState(contents);
    if (state === undefined) throw new Error("Service state is invalid or unsupported.");
    const serviceUnit = await serviceUnitFromEnvironment(managerEnvironment);
    const logPath = await serviceLogPath(options, serviceUnit);
    if (logPath !== undefined) {
      await boundServiceLog(logPath);
      logTimer = setInterval(
        () => void boundServiceLog(logPath),
        SERVICE_LOG_CHECK_INTERVAL_MS,
      ).unref();
    }
    const launcher = new Launcher(baseDir, state, {
      environment,
      ...(serviceUnit === undefined ? {} : { serviceUnit }),
      ...(output === undefined ? {} : { output }),
      ...(windows ? { lockPath: serviceLauncherLockPath(baseDir) } : {}),
    });
    // Ending a scheduled task kills its console host without a signal; the console read fails instead.
    const watchConsole = windows && process.stdin.isTTY === true;
    const onConsoleLost = () => void launcher.stop("SIGTERM");
    if (watchConsole) {
      process.stdin.on("error", () => undefined);
      process.stdin.once("close", onConsoleLost);
      process.stdin.resume();
    }
    try {
      await launcher.run();
    } finally {
      if (watchConsole) {
        process.stdin.off("close", onConsoleLost);
        process.stdin.destroy();
      }
    }
  } catch (cause) {
    if (output !== undefined) {
      NodeFS.writeSync(
        output,
        `[service-launcher] ${cause instanceof Error ? cause.message : String(cause)}\n`,
      );
    }
    // Agents the server left behind keep the console host, and so the task, running; ending it
    // lets the next repeating trigger start the service again.
    if (windows && options.serviceUnit !== undefined) {
      const taskName = serviceTaskName(process.env.USERDOMAIN ?? "", process.env.USERNAME ?? "");
      NodeChildProcess.spawnSync("schtasks", ["/End", "/TN", taskName], {
        stdio: "ignore",
        windowsHide: true,
      });
    }
    throw cause;
  } finally {
    clearInterval(logTimer);
    if (output !== undefined) NodeFS.closeSync(output);
  }
}
