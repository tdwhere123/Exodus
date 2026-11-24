import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { collectUint8StreamText } from "@t3tools/shared/collectStreamText";

const WINDOWS_COMMAND_NOT_FOUND_PATTERNS = [
  /is not recognized as an internal or external command/i,
  /n.o . reconhecido como um comando interno/i,
  /non . riconosciuto come comando interno o esterno/i,
  /n.est pas reconnu en tant que commande interne/i,
  /no se reconoce como un comando interno o externo/i,
  /wird nicht als interner oder externer befehl/i,
] as const;

export const isWindowsCommandNotFound = Effect.fn("isWindowsCommandNotFound")(function* (
  code: number | null,
  stderr: string,
) {
  const platform = yield* HostProcess.Platform;
  if (platform !== "win32") return false;
  if (code === 9009) return true;
  return WINDOWS_COMMAND_NOT_FOUND_PATTERNS.some((pattern) => pattern.test(stderr));
});

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export interface SpawnAndCollectOptions {
  readonly maxStdoutBytes?: number | undefined;
  readonly maxStderrBytes?: number | undefined;
  readonly forceKillAfter?: Duration.Input | undefined;
}

export class CommandNotFoundError extends Schema.TaggedError<
  CommandNotFoundError,
  { readonly brand: unique symbol }
>()("CommandNotFoundError", {
  binaryPath: Schema.String,
  exitCode: Schema.Number,
  stdoutLength: Schema.Number,
  stderrLength: Schema.Number,
}) {
  override get message(): string {
    return `Command ${this.binaryPath} was not found (exit code ${this.exitCode}).`;
  }
}

const isCommandNotFoundError = Schema.is(CommandNotFoundError);

export class CommandOutputLimitError extends Schema.TaggedError<
  CommandOutputLimitError,
  { readonly brand: unique symbol }
>()("CommandOutputLimitError", {
  stream: Schema.Literals(["stdout", "stderr"]),
  maxBytes: Schema.Number,
}) {
  override get message(): string {
    return `Command produced too much ${this.stream} (limit ${this.maxBytes} bytes).`;
  }
}

export function isCommandMissingCause(error: unknown): boolean {
  if (isCommandNotFoundError(error)) return true;
  return error instanceof PlatformError.PlatformError && error.reason._tag === "NotFound";
}

// A timed-out child interrupts with SIGTERM and then waits for exit, so a CLI
// that ignores SIGTERM would hold the caller's timeout open without forceKillAfter.
const DEFAULT_FORCE_KILL_AFTER: Duration.Input = "1 second";
const DEFAULT_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

function withForceKill(
  command: ChildProcess.Command,
  forceKillAfter: Duration.Input,
): ChildProcess.Command {
  if (!ChildProcess.isStandardCommand(command) || command.options.forceKillAfter !== undefined) {
    return command;
  }
  return ChildProcess.make(command.command, command.args, {
    ...command.options,
    forceKillAfter,
  });
}

export const spawnAndCollect = Effect.fn("spawnAndCollect")(function* (
  binaryPath: string,
  command: ChildProcess.Command,
  options?: SpawnAndCollectOptions,
) {
  const maxStdoutBytes = options?.maxStdoutBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxStderrBytes = options?.maxStderrBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const forceKillAfter = options?.forceKillAfter ?? DEFAULT_FORCE_KILL_AFTER;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(withForceKill(command, forceKillAfter));
  const [stdout, stderr, exitCode] = yield* Effect.all(
    [
      collectUint8StreamText({ stream: child.stdout, maxBytes: maxStdoutBytes }),
      collectUint8StreamText({ stream: child.stderr, maxBytes: maxStderrBytes }),
      child.exitCode.pipe(Effect.map(Number)),
    ],
    { concurrency: "unbounded" },
  );

  const oversized = stdout.truncated ? "stdout" : stderr.truncated ? "stderr" : undefined;
  if (oversized !== undefined) {
    return yield* new CommandOutputLimitError({
      stream: oversized,
      maxBytes: oversized === "stdout" ? maxStdoutBytes : maxStderrBytes,
    });
  }
  const result: CommandResult = { stdout: stdout.text, stderr: stderr.text, code: exitCode };
  if (yield* isWindowsCommandNotFound(exitCode, stderr.text)) {
    return yield* new CommandNotFoundError({
      binaryPath,
      exitCode,
      stdoutLength: stdout.text.length,
      stderrLength: stderr.text.length,
    });
  }
  return result;
}, Effect.scoped);
