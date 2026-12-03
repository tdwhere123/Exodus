import * as HostProcess from "@exodus/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { CliError } from "effect/cli";

import * as ProcessRunner from "../../../../platform/process/processRunner.ts";
import {
  SERVICE_UNIT_ENV,
  renderSystemdEnvironmentAssignment,
  systemdUnitDirectoryOf,
} from "./serviceProtocol.ts";

export class BootServiceCommandError extends Schema.TaggedError<BootServiceCommandError>()(
  "BootServiceCommandError",
  {
    step: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    stdoutLength: Schema.optional(Schema.Number),
    stderrLength: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.exitCode === undefined
      ? `Background setup failed while ${this.step}.`
      : `Background setup failed while ${this.step} (exit code ${this.exitCode}).`;
  }
}

export class BootServiceBaseDirUnsupportedError extends Schema.TaggedError<BootServiceBaseDirUnsupportedError>()(
  "BootServiceBaseDirUnsupportedError",
  { baseDir: Schema.String },
) {
  override get message(): string {
    return `systemd cannot run T3 Code from ${JSON.stringify(this.baseDir)}: the path contains a quote, backslash or control character. Choose another T3 home with --base-dir.`;
  }

  override get [CliError.userMessage]() {
    return this.message;
  }
}

const BOOT_SERVICE_NAME = "exodus";
export const BOOT_SERVICE_UNIT_FILE = `${BOOT_SERVICE_NAME}.service`;
// Distinct from the desktop bundle id so launchd and TCC records never collide.
export const BOOT_SERVICE_LAUNCHD_LABEL = "com.exodus.exodus.service";
export const BOOT_SERVICE_PLIST_FILE = `${BOOT_SERVICE_LAUNCHD_LABEL}.plist`;
export const BOOT_SERVICE_LOG_FILE = "boot-service.log";
/** `schtasks /Query /HRESULT` exits with this when the task is not registered. */
export const WINDOWS_TASK_NOT_FOUND = 0x80070002;
/** Task Scheduler keeps its own copy; this one lets status and repair read the task back. */
export const BOOT_SERVICE_TASK_FILE = `${BOOT_SERVICE_NAME}-task.xml`;

/** systemd expands `%` specifiers, including in unquoted append-log paths. */
function escapeSystemdSpecifiers(value: string): string {
  return value.replaceAll("%", "%%");
}

function quoteSystemdValue(value: string): string {
  const escaped = escapeSystemdSpecifiers(value);
  return /[\s"'\\]/.test(escaped)
    ? `"${escaped.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
    : escaped;
}

/** Windows paths cannot contain `"`; only backslashes before the closing quote need doubling. */
const quoteWindowsArgument = (value: string) => `"${value.replace(/(\\+)$/, "$1$1")}"`;

export interface BootServicePlan {
  readonly program: ReadonlyArray<string>;
  readonly baseDir: string;
  readonly logPath: string;
  readonly unitPath: string;
  readonly installBinDir?: string;
  readonly environmentPath?: string;
  readonly handedOff?: boolean;
}

// systemd refuses quotes, backslashes and controls in the executable, even quoted.
export const systemdUnsafeValue = (plan: BootServicePlan) =>
  /[\x00-\x1f\x7f"'\\]/.test(plan.program[0] ?? "");

/** Service units cannot rely on the user's shell or PATH. */
export function renderBootServiceUnit(plan: BootServicePlan): string {
  if (systemdUnsafeValue(plan)) {
    throw new BootServiceBaseDirUnsupportedError({ baseDir: plan.baseDir });
  }
  // The user manager has no reliable network-online target; server networking retries itself.
  return [
    "[Unit]",
    "Description=T3 Code server",
    "StartLimitIntervalSec=300",
    "StartLimitBurst=5",
    "",
    "[Service]",
    "Type=simple",
    "WorkingDirectory=%h",
    ...(plan.environmentPath === undefined
      ? []
      : [renderSystemdEnvironmentAssignment("PATH", plan.environmentPath)]),
    renderSystemdEnvironmentAssignment("EXODUS_HOME", plan.baseDir),
    ...(plan.installBinDir === undefined
      ? []
      : [renderSystemdEnvironmentAssignment("EXODUS_INSTALL_BIN_DIR", plan.installBinDir)]),
    renderSystemdEnvironmentAssignment(SERVICE_UNIT_ENV, BOOT_SERVICE_UNIT_FILE),
    `ExecStart=${plan.program.map(quoteSystemdValue).join(" ")}`,
    // Launcher marks an explicit stop first; systemd SIGKILLs the cgroup if that times out.
    "KillMode=mixed",
    // Helpers share this cgroup; default OOMPolicy=stop would stop the unit if one is OOM-killed.
    "OOMPolicy=continue",
    "Restart=always",
    "RestartSec=5",
    "CPUWeight=1000",
    "IOWeight=1000",
    // Reclaim takes the agents' unprotected pages first; root caps user.slice / user@.service.
    "MemoryLow=1536M",
    // Lowest user-manager score (below other services at 200 and agents at 800); protect drops further.
    "OOMScoreAdjust=100",
    "ManagedOOMPreference=avoid",
    `StandardOutput=append:${escapeSystemdSpecifiers(plan.logPath)}`,
    `StandardError=append:${escapeSystemdSpecifiers(plan.logPath)}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

function escapeXmlText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Launch agents cannot rely on the user's shell or PATH. */
export function renderBootServicePlist(
  plan: BootServicePlan,
  options: { readonly homeDir: string; readonly environmentPath: string },
): string {
  // Allow 90s stops for update handoffs.
  // Interactive avoids background throttling.
  // AbandonProcessGroup=false reaps agents only on launcher exit, preserving them across child updates.
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
    `<plist version="1.0">`,
    `<dict>`,
    `  <key>Label</key>`,
    `  <string>${BOOT_SERVICE_LAUNCHD_LABEL}</string>`,
    `  <key>ProgramArguments</key>`,
    `  <array>`,
    ...plan.program.map((argument) => `    <string>${escapeXmlText(argument)}</string>`),
    `  </array>`,
    `  <key>EnvironmentVariables</key>`,
    `  <dict>`,
    `    <key>PATH</key>`,
    `    <string>${escapeXmlText(options.environmentPath)}</string>`,
    `    <key>EXODUS_HOME</key>`,
    `    <string>${escapeXmlText(plan.baseDir)}</string>`,
    ...(plan.installBinDir === undefined
      ? []
      : [
          `    <key>EXODUS_INSTALL_BIN_DIR</key>`,
          `    <string>${escapeXmlText(plan.installBinDir)}</string>`,
        ]),
    `    <key>${SERVICE_UNIT_ENV}</key>`,
    `    <string>${BOOT_SERVICE_PLIST_FILE}</string>`,
    `  </dict>`,
    `  <key>WorkingDirectory</key>`,
    `  <string>${escapeXmlText(options.homeDir)}</string>`,
    `  <key>RunAtLoad</key>`,
    `  <true/>`,
    `  <key>KeepAlive</key>`,
    `  <true/>`,
    `  <key>ThrottleInterval</key>`,
    `  <integer>5</integer>`,
    `  <key>ExitTimeOut</key>`,
    `  <integer>90</integer>`,
    `  <key>ProcessType</key>`,
    `  <string>Interactive</string>`,
    `  <key>StandardOutPath</key>`,
    `  <string>${escapeXmlText(plan.logPath)}</string>`,
    `  <key>StandardErrorPath</key>`,
    `  <string>${escapeXmlText(plan.logPath)}</string>`,
    `</dict>`,
    `</plist>`,
    ``,
  ].join("\n");
}

/**
 * Task Scheduler can neither set variables nor redirect output, so the launcher takes them as
 * flags. A console program started by a task opens a window unless a headless console hosts it.
 * No XML declaration: the file is written as UTF-16LE with a BOM (see `encodeServiceTask`).
 */
export function renderBootServiceTask(
  plan: BootServicePlan,
  options: { readonly userId: string; readonly homeDir: string; readonly conhostPath: string },
): string {
  const launcherArguments = [
    ...plan.program,
    "--base-dir",
    plan.baseDir,
    "--log-file",
    plan.logPath,
    "--service-unit",
    BOOT_SERVICE_TASK_FILE,
  ]
    .map(quoteWindowsArgument)
    .join(" ");
  // conhost reports exit code 0 whatever the launcher returns, so restart-on-failure never
  // fires. A repeating trigger with IgnoreNew starts the task again within a minute instead.
  // Priority 5 is normal; the default 7 runs below it.
  return [
    `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">`,
    `  <RegistrationInfo>`,
    `    <Description>T3 Code server</Description>`,
    `  </RegistrationInfo>`,
    `  <Triggers>`,
    `    <LogonTrigger>`,
    `      <UserId>${escapeXmlText(options.userId)}</UserId>`,
    `    </LogonTrigger>`,
    `    <TimeTrigger>`,
    `      <StartBoundary>2000-01-01T00:00:00</StartBoundary>`,
    `      <Repetition>`,
    `        <Interval>PT1M</Interval>`,
    `      </Repetition>`,
    `    </TimeTrigger>`,
    `  </Triggers>`,
    `  <Principals>`,
    `    <Principal id="Author">`,
    `      <UserId>${escapeXmlText(options.userId)}</UserId>`,
    `      <LogonType>InteractiveToken</LogonType>`,
    `      <RunLevel>LeastPrivilege</RunLevel>`,
    `    </Principal>`,
    `  </Principals>`,
    `  <Settings>`,
    `    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>`,
    `    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>`,
    `    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>`,
    `    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>`,
    `    <Priority>5</Priority>`,
    `  </Settings>`,
    `  <Actions Context="Author">`,
    `    <Exec>`,
    `      <Command>${escapeXmlText(options.conhostPath)}</Command>`,
    `      <Arguments>--headless ${escapeXmlText(launcherArguments)}</Arguments>`,
    `      <WorkingDirectory>${escapeXmlText(options.homeDir)}</WorkingDirectory>`,
    `    </Exec>`,
    `  </Actions>`,
    `</Task>`,
    ``,
  ].join("\n");
}

export type BootServiceStep = {
  readonly step: string;
  /** Non-zero exit is logged and ignored. */
  readonly optional?: boolean;
  readonly timeout?: Duration.Input;
} & (
  | { readonly command: string; readonly args: ReadonlyArray<string> }
  /** A step no command can do, such as waiting for the Windows launcher to exit. */
  | { readonly run: Effect.Effect<void, BootServiceCommandError> }
);

/** Must exceed systemd TimeoutStopSec and launchd ExitTimeOut (both 90s) to avoid shutdown races. */
const STOP_STEP_TIMEOUT = Duration.seconds(120);

export interface BootServiceHandoff {
  readonly prepare: ReadonlyArray<BootServiceStep>;
  readonly restart: ReadonlyArray<BootServiceStep>;
}

export interface BootServiceManager {
  readonly kind: "systemd" | "launchd" | "schtasks";
  readonly unitPath: string;
  readonly render: (plan: BootServicePlan) => string;
  readonly stop: ReadonlyArray<BootServiceStep>;
  readonly activate: ReadonlyArray<BootServiceStep>;
  readonly restart: ReadonlyArray<BootServiceStep>;
  /** Queue a restart owned by the manager, since stopping would kill the caller. */
  readonly handoff?: BootServiceHandoff;
  readonly deactivate: ReadonlyArray<BootServiceStep>;
  readonly finalize: ReadonlyArray<BootServiceStep>;
}

const defaultSystemdUnitDir = (path: Path.Path, homeDir: string, xdgConfigHome: string) =>
  path.join(
    path.isAbsolute(xdgConfigHome) ? xdgConfigHome : path.join(homeDir, ".config"),
    "systemd",
    "user",
  );

const scheduledTaskPath = (path: Path.Path, localAppData: string) =>
  path.join(localAppData, "exodus", BOOT_SERVICE_TASK_FILE);

const launchdPlistPath = (path: Path.Path, homeDir: string) =>
  path.join(homeDir, "Library", "LaunchAgents", BOOT_SERVICE_PLIST_FILE);

function systemdManager(input: {
  readonly path: Path.Path;
  readonly unitDir: string;
}): BootServiceManager {
  const unitPath = input.path.join(input.unitDir, BOOT_SERVICE_UNIT_FILE);
  // Once StartLimitBurst trips, systemd refuses every start until the failed state is cleared.
  const resetFailed = {
    step: "clearing the service's failed state",
    optional: true,
    command: "systemctl",
    args: ["--user", "reset-failed", BOOT_SERVICE_UNIT_FILE],
  };
  const prepareActivation = [
    {
      step: "reloading systemd user units",
      command: "systemctl",
      args: ["--user", "daemon-reload"],
    },
    {
      step: "enabling the service",
      command: "systemctl",
      args: ["--user", "enable", BOOT_SERVICE_UNIT_FILE],
    },
    resetFailed,
  ];
  return {
    kind: "systemd",
    unitPath,
    render: renderBootServiceUnit,
    stop: [
      {
        step: "stopping the installed service",
        command: "systemctl",
        args: ["--user", "stop", BOOT_SERVICE_UNIT_FILE],
        timeout: STOP_STEP_TIMEOUT,
      },
    ],
    activate: [
      ...prepareActivation,
      {
        step: "starting the service",
        command: "systemctl",
        args: ["--user", "restart", BOOT_SERVICE_UNIT_FILE],
      },
    ],
    restart: [
      resetFailed,
      {
        step: "restarting the service after a failed update",
        command: "systemctl",
        args: ["--user", "restart", BOOT_SERVICE_UNIT_FILE],
      },
    ],
    handoff: {
      prepare: prepareActivation,
      restart: [
        {
          step: "restarting the service",
          command: "systemctl",
          args: ["--user", "restart", "--no-block", BOOT_SERVICE_UNIT_FILE],
        },
      ],
    },
    deactivate: [
      {
        step: "stopping the service",
        command: "systemctl",
        args: ["--user", "disable", "--now", BOOT_SERVICE_UNIT_FILE],
        timeout: STOP_STEP_TIMEOUT,
      },
    ],
    finalize: [
      {
        step: "reloading systemd user units",
        command: "systemctl",
        args: ["--user", "daemon-reload"],
      },
    ],
  };
}

function launchdManager(input: {
  readonly path: Path.Path;
  readonly homeDir: string;
  readonly uid: number;
  readonly environmentPath: string;
}): BootServiceManager {
  const unitPath = launchdPlistPath(input.path, input.homeDir);
  const domainTarget = `gui/${input.uid}`;
  const serviceTarget = `${domainTarget}/${BOOT_SERVICE_LAUNCHD_LABEL}`;
  // Unloaded jobs may reject bootout/enable. Bootstrap starts RunAtLoad/KeepAlive jobs; kickstart would restart them.
  return {
    kind: "launchd",
    unitPath,
    render: (plan) =>
      renderBootServicePlist(plan, {
        homeDir: input.homeDir,
        environmentPath: input.environmentPath,
      }),
    // bootout --wait is undocumented but waits through ExitTimeOut, preventing bootstrap EIO races.
    stop: [
      {
        step: "stopping the installed launch agent",
        command: "launchctl",
        args: ["bootout", "--wait", serviceTarget],
        optional: true,
        timeout: STOP_STEP_TIMEOUT,
      },
    ],
    activate: [
      // A persisted `launchctl disable` override refuses bootstrap; clear it.
      {
        step: "enabling the launch agent",
        command: "launchctl",
        args: ["enable", serviceTarget],
        optional: true,
      },
      {
        step: "starting the service",
        command: "launchctl",
        args: ["bootstrap", domainTarget, unitPath],
      },
    ],
    restart: [
      {
        step: "restarting the service after a failed update",
        command: "launchctl",
        args: ["bootstrap", domainTarget, unitPath],
      },
    ],
    // Persisted launchctl disable overrides would block reinstall.
    deactivate: [
      {
        step: "stopping the service",
        command: "launchctl",
        args: ["bootout", "--wait", serviceTarget],
        optional: true,
        timeout: STOP_STEP_TIMEOUT,
      },
    ],
    finalize: [],
  };
}

export interface WindowsSession {
  readonly localAppData: string;
  /** `DOMAIN\user`, the account whose logon starts the task. */
  readonly userId: string;
  readonly taskName: string;
  readonly systemRoot: string;
}

/** The steps one `schtasks` command cannot do. */
interface WindowsTaskSteps {
  /** Disables the task, or the repeating trigger restarts a service that should stay stopped. */
  readonly disable: Effect.Effect<void, BootServiceCommandError>;
  /** Ends the task and waits for its launcher to exit; Task Scheduler does not wait. */
  readonly stopLauncher: Effect.Effect<void, BootServiceCommandError>;
  readonly remove: Effect.Effect<void, BootServiceCommandError>;
}

function schtasksManager(input: {
  readonly path: Path.Path;
  readonly homeDir: string;
  readonly session: WindowsSession;
  readonly steps: WindowsTaskSteps;
}): BootServiceManager {
  const unitPath = scheduledTaskPath(input.path, input.session.localAppData);
  const task = ["/TN", input.session.taskName];
  const register = {
    step: "registering the scheduled task",
    command: "schtasks",
    args: ["/Create", "/XML", unitPath, ...task, "/F"],
  };
  const run = { step: "starting the service", command: "schtasks", args: ["/Run", ...task] };
  const stop: ReadonlyArray<BootServiceStep> = [
    { step: "disabling the scheduled task", run: input.steps.disable },
    {
      step: "stopping the installed service",
      run: input.steps.stopLauncher,
      timeout: STOP_STEP_TIMEOUT,
    },
  ];
  return {
    kind: "schtasks",
    unitPath,
    render: (plan) =>
      renderBootServiceTask(plan, {
        userId: input.session.userId,
        homeDir: input.homeDir,
        conhostPath: input.path.join(input.session.systemRoot, "System32", "conhost.exe"),
      }),
    stop,
    // Registration also enables the task.
    activate: [register, run],
    restart: [
      {
        step: "enabling the scheduled task",
        command: "schtasks",
        args: ["/Change", ...task, "/ENABLE"],
      },
      { ...run, step: "restarting the service after a failed update" },
    ],
    // Ending the task kills only its console host; the launcher sees the console close and
    // stops gracefully while the replacement waits for its lock.
    handoff: {
      prepare: [register],
      restart: [
        {
          step: "ending the scheduled task",
          command: "schtasks",
          args: ["/End", ...task],
          optional: true,
        },
        { ...run, step: "restarting the service" },
      ],
    },
    deactivate: [...stop, { step: "removing the scheduled task", run: input.steps.remove }],
    finalize: [],
  };
}

export function selectBootServiceManager(input: {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly xdgConfigHome: string;
  readonly systemdUnitDir: string | undefined;
  readonly uid: number | undefined;
  readonly path: Path.Path;
  readonly environmentPath: string;
  readonly windows?: { readonly session: WindowsSession; readonly steps: WindowsTaskSteps };
}): BootServiceManager | undefined {
  if (input.homeDir === "") {
    return undefined;
  }
  if (input.platform === "win32" && input.windows !== undefined) {
    return schtasksManager({ path: input.path, homeDir: input.homeDir, ...input.windows });
  }
  if (input.platform === "linux") {
    return systemdManager({
      path: input.path,
      unitDir:
        input.systemdUnitDir ??
        defaultSystemdUnitDir(input.path, input.homeDir, input.xdgConfigHome),
    });
  }
  if (input.platform === "darwin" && input.uid !== undefined) {
    return launchdManager({
      path: input.path,
      homeDir: input.homeDir,
      uid: input.uid,
      environmentPath: input.environmentPath,
    });
  }
  return undefined;
}

const decodeSystemdUnitPaths = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ data: Schema.Array(Schema.String) })),
);

// The manager may not share the installer's environment; JSON preserves spaces in its paths.
export const readSystemdUnitDirectory = Effect.fn("cloud.boot_service.read_systemd_unit_directory")(
  function* (runner: ProcessRunner.ProcessRunner["Service"]) {
    const result = yield* runner.run({
      command: "busctl",
      args: [
        "--user",
        "--json=short",
        "get-property",
        "org.freedesktop.systemd1",
        "/org/freedesktop/systemd1",
        "org.freedesktop.systemd1.Manager",
        "UnitPath",
      ],
      timeout: Duration.seconds(5),
    });
    if (result.code !== 0) return undefined;
    const { data } = yield* decodeSystemdUnitPaths(result.stdout);
    return systemdUnitDirectoryOf(data);
  },
  Effect.orElseSucceed(() => undefined),
);

/** Where this platform's service manager keeps the unit, whether or not one is installed. */
export const bootServiceUnitPath = Effect.fn("cloud.boot_service.unit_path")(function* () {
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const homeDir = yield* HostProcess.HomeDirectory;
  if (homeDir === "") return undefined;
  if (platform === "darwin") return launchdPlistPath(path, homeDir);
  if (platform === "win32") {
    const localAppData = (yield* HostProcess.Environment).LOCALAPPDATA ?? "";
    return localAppData === "" ? undefined : scheduledTaskPath(path, localAppData);
  }
  if (platform !== "linux") return undefined;
  const unitDir =
    (yield* readSystemdUnitDirectory(yield* ProcessRunner.ProcessRunner)) ??
    defaultSystemdUnitDir(path, homeDir, (yield* HostProcess.Environment).XDG_CONFIG_HOME ?? "");
  return path.join(unitDir, BOOT_SERVICE_UNIT_FILE);
});

export class BootServiceUnsupportedError extends Schema.TaggedError<BootServiceUnsupportedError>()(
  "BootServiceUnsupportedError",
  { platform: Schema.String },
) {
  override get message(): string {
    return `Background setup supports Linux with systemd, macOS with launchd, and Windows with Task Scheduler; this machine reports '${this.platform}'.`;
  }
}

export class BootServiceInstallError extends Schema.TaggedError<BootServiceInstallError>()(
  "BootServiceInstallError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not set up the T3 Code background service.";
  }
}

const BootServiceProblem = Schema.Literals([
  "user-manager-unavailable",
  "linger-unavailable",
  "linger-disabled",
  "service-disabled",
  "service-stopped",
  "restart-pending",
]);
export type BootServiceProblem = typeof BootServiceProblem.Type;

export function formatBootServiceProblem(
  problem: BootServiceProblem,
  commands: { readonly install: string; readonly restart: string } = {
    install: "exodus service install",
    restart: "exodus service restart",
  },
): string {
  switch (problem) {
    case "user-manager-unavailable":
      return "Cannot reach the systemd user manager. Run `systemctl --user status` in a login session for the service user. Install your distribution's systemd user-session support if it is missing; do not run T3 with sudo.";
    case "linger-unavailable":
      return 'Cannot check whether this user can run services after logout. Run `loginctl show-user "$(id -un)" --property=Linger` and check that systemd-logind is available.';
    case "linger-disabled":
      return 'Lingering is disabled. T3 Code will stop when your last login session ends and will not start at boot. Run `sudo loginctl enable-linger "$(id -un)"` on this machine, then retry the service command as your normal user.';
    case "service-disabled":
      return `The service is not enabled to start automatically. Run \`${commands.install}\` to repair it.`;
    case "service-stopped":
      return `The service is not running. Check the service log (on Linux, also \`systemctl --user status ${BOOT_SERVICE_UNIT_FILE}\`), then run \`${commands.install}\`.`;
    case "restart-pending":
      return `A newer version is installed but the service is still running the previous one. Run \`${commands.restart}\` to switch.`;
  }
}

export class BootServicePrerequisiteError extends Schema.TaggedError<BootServicePrerequisiteError>()(
  "BootServicePrerequisiteError",
  { problem: BootServiceProblem, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `[${this.problem}] ${formatBootServiceProblem(this.problem)}`;
  }
}

export class BootServiceUpdatePendingError extends Schema.TaggedError<BootServiceUpdatePendingError>()(
  "BootServiceUpdatePendingError",
  { recoveryCommand: Schema.optional(Schema.String) },
) {
  override get message(): string {
    if (this.recoveryCommand !== undefined) {
      return `A remote server update is still pending, but its service definition is missing. With the service stopped, run this on the server machine: ${this.recoveryCommand}\nWait for the update to finish or roll back, stop the foreground launcher with Ctrl-C, then retry the install.`;
    }
    return "A remote server update is still pending. Wait for it to finish, then retry.";
  }
}

export class BootServiceDowngradeRefusedError extends Schema.TaggedError<BootServiceDowngradeRefusedError>()(
  "BootServiceDowngradeRefusedError",
  {
    installedVersion: Schema.String,
    targetVersion: Schema.String,
  },
) {
  override get message(): string {
    return `Refusing to replace t3@${this.installedVersion} with older t3@${this.targetVersion}. Run the command again with --allow-downgrade to continue.`;
  }
}

export const formatBootServiceBaseDirOption = (baseDir: string) =>
  `--base-dir '${baseDir.replaceAll("'", `'"'"'`)}'`;

export class BootServiceOtherBaseDirError extends Schema.TaggedError<BootServiceOtherBaseDirError>()(
  "BootServiceOtherBaseDirError",
  {
    installedBaseDir: Schema.String,
    baseDir: Schema.String,
  },
) {
  override get message(): string {
    return `The Exodus service on this machine serves ${this.installedBaseDir}, not ${this.baseDir}. Pass ${formatBootServiceBaseDirOption(this.installedBaseDir)} to manage it, or run \`exodus service uninstall ${formatBootServiceBaseDirOption(this.installedBaseDir)}\` first to move it; both data directories are kept.`;
  }

  // A refusal the user fixes by rerunning, so the CLI prints the message, not a stack trace.
  override get [CliError.userMessage]() {
    return this.message;
  }
}

export type BootServiceError =
  | BootServiceUnsupportedError
  | BootServiceBaseDirUnsupportedError
  | BootServiceOtherBaseDirError
  | BootServiceCommandError
  | BootServiceInstallError
  | BootServicePrerequisiteError
  | BootServiceUpdatePendingError
  | BootServiceDowngradeRefusedError;

export interface BootServiceStatus {
  readonly supported: boolean;
  readonly installed: boolean;
  readonly current: boolean;
  readonly installedVersion?: string;
  readonly installedBaseDir?: string;
  /** Set when the installed unit serves a different T3 home than this CLI. */
  readonly otherBaseDir?: string;
  readonly problems?: ReadonlyArray<BootServiceProblem>;
  readonly unitPath: string;
  readonly logPath: string;
}
