import type { ResourceMonitorProcessTableEntry } from "@exodus/contracts/host";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../../platform/process/processRunner.ts";
import { truncateTerminalWireLabel } from "./TerminalSession.ts";

export const DEFAULT_SUBPROCESS_POLL_INTERVAL_MS = 1_000;
export const MAX_SUBPROCESS_POLL_INTERVAL_MS = 60_000;
// `ps` and WMI can take seconds on a loaded host and their tables are still
// valid then; the timeout only ends a query that is truly stuck.
export const PROCESS_TABLE_QUERY_TIMEOUT = "15 seconds";
// closeIdle queries while holding the thread lock, so it keeps a short budget
// rather than stalling other operations on that thread behind a slow table.
export const CLOSE_IDLE_QUERY_TIMEOUT = { posix: "1 second", win32: "1500 millis" } as const;
// Discover children started without terminal input or output.
export const QUIET_SUBPROCESS_SNAPSHOT_EVERY_TICKS = 30;

export class TerminalSubprocessCheckError extends Schema.TaggedError<TerminalSubprocessCheckError>()(
  "TerminalSubprocessCheckError",
  {
    cause: Schema.optional(Schema.Defect()),
    command: Schema.Literals(["powershell", "ps", "resource-monitor"]),
    exitCode: Schema.optional(Schema.NullOr(Schema.Number)),
    timedOut: Schema.optional(Schema.Boolean),
    stdoutTruncated: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    const details = [
      this.exitCode !== undefined && this.exitCode !== null ? `exit code ${this.exitCode}` : null,
      this.timedOut ? "timed out" : null,
      this.stdoutTruncated ? "output truncated" : null,
    ]
      .filter((detail) => detail !== null)
      .join(", ");
    return `Failed to inspect terminal subprocesses with ${this.command}${details.length > 0 ? ` (${details})` : ""}`;
  }
}

export class TerminalProcessSignalError extends Schema.TaggedError<TerminalProcessSignalError>()(
  "TerminalProcessSignalError",
  {
    cause: Schema.optional(Schema.Defect()),
    signal: Schema.Literals(["SIGTERM", "SIGKILL"]),
    terminalPid: Schema.Number,
  },
) {
  override get message(): string {
    return `Failed to send ${this.signal} to terminal process ${this.terminalPid}`;
  }
}

export interface TerminalSubprocessInspectResult {
  readonly hasRunningSubprocess: boolean;
  readonly childCommand: string | null;
  readonly processIds: ReadonlyArray<number>;
}

export interface TerminalSubprocessInspector {
  (
    terminalPid: number,
    shell: string | null,
  ): Effect.Effect<TerminalSubprocessInspectResult, TerminalSubprocessCheckError>;
}

export function normalizeChildCommandName(raw: string, platform: NodeJS.Platform): string | null {
  let trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("(") && trimmed.endsWith(")"))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  const separators = platform === "win32" ? /[\\/]/ : /\//;
  const base = (trimmed.split(separators).at(-1) ?? trimmed).trim();
  const withoutExe =
    platform === "win32" && base.toLowerCase().endsWith(".exe") ? base.slice(0, -4) : base;
  return withoutExe.length > 0 ? withoutExe : null;
}

interface TerminalProcessTableSnapshot {
  readonly childrenByParent: ReadonlyMap<number, ReadonlyArray<number>>;
  readonly commandById: ReadonlyMap<number, string>;
}

// Idles at least four times as long as the last fallback query took, so a slow
// process table never keeps the poll loop busy most of the time.
export function subprocessSnapshotPollDelayMs(
  pollIntervalMs: number,
  failureCount: number,
  queryElapsedMs: number,
): number {
  return Math.min(
    Math.max(pollIntervalMs * 2 ** failureCount, queryElapsedMs * 4),
    MAX_SUBPROCESS_POLL_INTERVAL_MS,
  );
}

export function parsePosixProcessTable(stdout: string): TerminalProcessTableSnapshot {
  const childrenByParent = new Map<number, number[]>();
  const commandById = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/g)) {
    // The final comm column can contain spaces; only the first two tokens are structural.
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    if (!Number.isInteger(pid) || !Number.isInteger(ppid)) continue;
    commandById.set(pid, (match[3] ?? "").trim());
    const children = childrenByParent.get(ppid) ?? [];
    children.push(pid);
    childrenByParent.set(ppid, children);
  }
  return { childrenByParent, commandById };
}

export function processTableSnapshotFromProcesses(
  processes: ReadonlyArray<ResourceMonitorProcessTableEntry>,
): TerminalProcessTableSnapshot {
  const childrenByParent = new Map<number, number[]>();
  const commandById = new Map<number, string>();
  for (const process of processes) {
    const { pid, ppid: parentPid, name } = process;
    if (!Number.isInteger(pid) || !Number.isInteger(parentPid)) continue;
    commandById.set(pid, name.trim());
    const children = childrenByParent.get(parentPid) ?? [];
    children.push(pid);
    childrenByParent.set(parentPid, children);
  }
  return { childrenByParent, commandById };
}

// A root with one of these names is still an interactive shell, e.g. after `.bashrc` runs `exec zsh`.
const INTERACTIVE_SHELL_NAMES = new Set([
  "bash",
  "zsh",
  "fish",
  "sh",
  "dash",
  "ksh",
  "mksh",
  "tcsh",
  "csh",
  "nu",
]);

export function deriveSubprocessInspectResult(
  snapshot: TerminalProcessTableSnapshot,
  terminalPid: number,
  shell: string | null,
  platform: NodeJS.Platform,
  foregroundProcessGroup?: number | null,
): TerminalSubprocessInspectResult {
  const commandName = (pid: number) =>
    normalizeChildCommandName(snapshot.commandById.get(pid) ?? "", platform);
  const shellName = commandName(terminalPid);
  const rootIsCommand =
    platform !== "win32" &&
    shell !== null &&
    shellName !== null &&
    shellName !== normalizeChildCommandName(shell, platform) &&
    !INTERACTIVE_SHELL_NAMES.has(shellName.replace(/^-/, ""));
  // Async prompt themes fork childless shell helpers that are not user commands;
  // a foreground job owns the terminal's process group, and an unknown one counts as foreground.
  const childPid = rootIsCommand
    ? terminalPid
    : (snapshot.childrenByParent.get(terminalPid) ?? []).find(
        (pid) =>
          shellName === null ||
          commandName(pid) !== shellName ||
          (snapshot.childrenByParent.get(pid)?.length ?? 0) > 0 ||
          (foregroundProcessGroup !== undefined && foregroundProcessGroup !== terminalPid),
      );
  if (childPid === undefined) {
    return { hasRunningSubprocess: false, childCommand: null, processIds: [] };
  }
  const processIds = new Set<number>([terminalPid]);
  const pending = [terminalPid];
  while (pending.length > 0) {
    const parentPid = pending.pop();
    if (parentPid === undefined) continue;
    for (const pid of snapshot.childrenByParent.get(parentPid) ?? []) {
      if (processIds.has(pid)) continue;
      processIds.add(pid);
      pending.push(pid);
    }
  }
  const normalized = commandName(childPid);
  return {
    hasRunningSubprocess: true,
    childCommand: normalized ? truncateTerminalWireLabel(normalized) : null,
    processIds: [...processIds],
  };
}

// Field 8 of /proc/<pid>/stat is the tty's foreground process group; comm (field 2) may hold spaces or parens.
export function parseProcStatForegroundProcessGroup(stat: string): number | null {
  const tpgid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[5]);
  return Number.isInteger(tpgid) ? tpgid : null;
}

const POSIX_PS_ABSOLUTE_PATHS = ["/bin/ps", "/usr/bin/ps"] as const;

// Resolve ps once; bare-name spawns repeatedly probe long PATHs during one-second polling.
export const resolvePosixPsCommand = Effect.fn("terminal.resolvePosixPsCommand")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  for (const candidate of POSIX_PS_ABSOLUTE_PATHS) {
    const exists = yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false));
    if (exists) return candidate;
  }
  return "ps";
});

export const posixProcessTableSnapshot = Effect.fn("terminal.posixProcessTableSnapshot")(function* (
  psCommand: string,
  timeout: Duration.Input,
): Effect.fn.Return<
  TerminalProcessTableSnapshot,
  TerminalSubprocessCheckError,
  ProcessRunner.ProcessRunner
> {
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const result = yield* processRunner
    .run({
      command: psCommand,
      args: ["-eo", "pid=,ppid=,comm="],
      timeout,
      maxOutputBytes: 524_288,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new TerminalSubprocessCheckError({
            cause,
            command: "ps",
          }),
      ),
    );
  if (result.code !== 0 || result.timedOut || result.stdoutTruncated) {
    // Reject partial tables; treating them as authoritative would clear process ids and mark terminals idle.
    return yield* new TerminalSubprocessCheckError({
      command: "ps",
      exitCode: result.code,
      timedOut: result.timedOut,
      stdoutTruncated: result.stdoutTruncated,
    });
  }
  return parsePosixProcessTable(result.stdout);
});

export const windowsProcessTableSnapshot = Effect.fn("terminal.windowsProcessTableSnapshot")(
  function* (
    timeout: Duration.Input,
  ): Effect.fn.Return<
    TerminalProcessTableSnapshot,
    TerminalSubprocessCheckError,
    ProcessRunner.ProcessRunner
  > {
    const processRunner = yield* ProcessRunner.ProcessRunner;
    const command =
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { Write-Output "$($_.ProcessId)|$($_.ParentProcessId)|$($_.Name)" }';
    const result = yield* processRunner
      .run({
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-Command", command],
        timeout,
        maxOutputBytes: 262_144,
        outputMode: "truncate",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.mapError(
          (cause) => new TerminalSubprocessCheckError({ cause, command: "powershell" }),
        ),
      );
    if (result.code !== 0 || result.timedOut || result.stdoutTruncated) {
      return yield* new TerminalSubprocessCheckError({
        command: "powershell",
        exitCode: result.code,
        timedOut: result.timedOut,
        stdoutTruncated: result.stdoutTruncated,
      });
    }
    const processes = result.stdout.split(/\r?\n/g).flatMap((line) => {
      const [pidRaw, ppidRaw, name = ""] = line.trim().split("|", 3);
      const pid = Number(pidRaw);
      const ppid = Number(ppidRaw);
      return Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid)
        ? [{ pid, ppid, name }]
        : [];
    });
    return processTableSnapshotFromProcesses(processes);
  },
);

export interface SubprocessInspectorSource {
  readonly acquireSubprocessInspector: (fallbackTimeout: Duration.Input) => Effect.Effect<{
    readonly inspector: Result.Result<TerminalSubprocessInspector, TerminalSubprocessCheckError>;
    readonly snapshotSucceeded: boolean;
    readonly queryElapsedMs: number;
  }>;
}

export function makeSubprocessInspectorSource(input: {
  readonly platform: NodeJS.Platform;
  readonly processRunner: ProcessRunner.ProcessRunner["Service"];
  readonly posixPsCommand: string | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly processTable?: Effect.Effect<
    ReadonlyArray<ResourceMonitorProcessTableEntry>,
    TerminalSubprocessCheckError
  >;
  readonly subprocessInspector?: TerminalSubprocessInspector;
  readonly foregroundProcessGroup?: (terminalPid: number) => Effect.Effect<number | null>;
}): SubprocessInspectorSource {
  const { platform, processRunner, posixPsCommand, fileSystem } = input;
  // Share one process table per poll; per-terminal scans can exhaust PIDs on busy hosts.
  // Timed on success and failure so the poll loop can pace the next query.
  const fallbackProcessTableSnapshot = (timeout: Duration.Input) =>
    (posixPsCommand === undefined
      ? windowsProcessTableSnapshot(timeout)
      : posixProcessTableSnapshot(posixPsCommand, timeout)
    ).pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, processRunner),
      Effect.result,
      Effect.timed,
      Effect.map(([elapsed, snapshot]) => ({
        snapshot,
        queryElapsedMs: Duration.toMillis(elapsed),
      })),
    );
  // `fallbackTimeout` only bounds the ps/WMI fallback; a native process table
  // or custom inspector is unaffected.
  const fetchProcessTableSnapshot = (
    fallbackTimeout: Duration.Input,
  ): Effect.Effect<{
    readonly snapshot: Result.Result<TerminalProcessTableSnapshot, TerminalSubprocessCheckError>;
    readonly snapshotSucceeded: boolean;
    readonly queryElapsedMs: number;
  }> =>
    input.processTable
      ? input.processTable.pipe(
          Effect.map((entries) => ({
            snapshot: Result.succeed(processTableSnapshotFromProcesses(entries)),
            snapshotSucceeded: true,
            queryElapsedMs: 0,
          })),
          Effect.catch(() =>
            fallbackProcessTableSnapshot(fallbackTimeout).pipe(
              Effect.map((fallback) => ({ ...fallback, snapshotSucceeded: false })),
            ),
          ),
        )
      : fallbackProcessTableSnapshot(fallbackTimeout).pipe(
          Effect.map((fallback) => ({
            ...fallback,
            snapshotSucceeded: Result.isSuccess(fallback.snapshot),
          })),
        );
  const foregroundProcessGroup =
    input.foregroundProcessGroup ??
    ((terminalPid: number) =>
      platform === "linux"
        ? fileSystem.readFileString(`/proc/${terminalPid}/stat`).pipe(
            Effect.map(parseProcStatForegroundProcessGroup),
            Effect.orElseSucceed(() => null),
          )
        : processRunner
            .run({
              command: posixPsCommand ?? "ps",
              args: ["-o", "tpgid=", "-p", String(terminalPid)],
              timeout: CLOSE_IDLE_QUERY_TIMEOUT.posix,
              timeoutBehavior: "timedOutResult",
            })
            .pipe(
              Effect.map((result) => {
                const tpgid = Number(result.stdout.trim());
                return result.code === 0 && !result.timedOut && Number.isInteger(tpgid) && tpgid > 0
                  ? tpgid
                  : null;
              }),
              Effect.orElseSucceed(() => null),
            ));
  const customSubprocessInspector = input.subprocessInspector;
  const acquireSubprocessInspector = (
    fallbackTimeout: Duration.Input,
  ): Effect.Effect<{
    readonly inspector: Result.Result<TerminalSubprocessInspector, TerminalSubprocessCheckError>;
    readonly snapshotSucceeded: boolean;
    readonly queryElapsedMs: number;
  }> =>
    customSubprocessInspector !== undefined
      ? Effect.succeed({
          inspector: Result.succeed(customSubprocessInspector),
          snapshotSucceeded: true,
          queryElapsedMs: 0,
        })
      : Effect.map(
          fetchProcessTableSnapshot(fallbackTimeout),
          ({ snapshot, snapshotSucceeded, queryElapsedMs }) => ({
            inspector: Result.map(
              snapshot,
              (table): TerminalSubprocessInspector =>
                (terminalPid, shell) => {
                  const result = deriveSubprocessInspectResult(table, terminalPid, shell, platform);
                  // Only shell-named childless children are ambiguous; read the foreground group for those alone.
                  if (
                    result.hasRunningSubprocess ||
                    platform === "win32" ||
                    (table.childrenByParent.get(terminalPid)?.length ?? 0) === 0
                  ) {
                    return Effect.succeed(result);
                  }
                  return Effect.map(foregroundProcessGroup(terminalPid), (group) =>
                    deriveSubprocessInspectResult(table, terminalPid, shell, platform, group),
                  );
                },
            ),
            snapshotSucceeded,
            queryElapsedMs,
          }),
        );
  return { acquireSubprocessInspector };
}
