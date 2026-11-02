import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord";
import type { EnvTarget } from "@earendil-works/pi-durable";
import {
  err,
  ok,
  ExecutionError,
  FileError,
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  type FileInfo,
  type FileWatcher,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLineReader,
  type WatchChange,
  type WatchTarget,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  PathEscapeError,
  probeIsolation,
  resolveContainedPath,
  spawnManaged,
  type IsolationLevel,
  type IsolationProbe,
  type ManagedSpawnRequest,
} from "../execution-env/index.js";

export type SecureLocalEnvOptions = {
  /** Working directory for commands; must resolve inside visibleRoot. Not the sandbox. */
  cwd: string;
  /** Read/visible root (sandbox). */
  visibleRoot: string;
  /** Write root; defaults to visibleRoot. Must be inside visibleRoot. */
  writeRoot?: string;
  /** Extra env keys retained after scrubEnvForChild. */
  envAllowlist?: readonly string[];
  /** Soft spill threshold for command output (bytes). Oversized → artifact, not refuse. */
  spillAfterBytes?: number;
  /** Default command timeout in seconds (Pi ShellExecOptions.timeout unit). */
  defaultTimeoutSec?: number;
  killGraceMs?: number;
};

type CtorOpts = {
  cwd: string;
  visibleRoot: string;
  writeRoot: string;
  isolation: IsolationProbe;
  inner: NodeExecutionEnv;
  envAllowlist?: readonly string[];
  spillAfterBytes?: number;
  defaultTimeoutSec?: number;
  killGraceMs?: number;
};

async function assertWriteRootInsideVisible(
  visibleRoot: string,
  writeRoot: string,
): Promise<{ visibleReal: string; writeReal: string }> {
  const visibleReal = await resolveContainedPath(visibleRoot, ".");
  const writeReal = await resolveContainedPath(visibleRoot, writeRoot);
  return { visibleReal, writeReal };
}

function toFileErr(error: unknown, path?: string): FileError {
  if (error instanceof PathEscapeError) {
    return new FileError("permission_denied", error.message, path ?? error.userPath);
  }
  if (error instanceof FileError) return error;
  const cause = error instanceof Error ? error : new Error(String(error));
  return new FileError("unknown", cause.message, path, cause);
}

/**
 * Secure local ExecutionEnv for Linux V1.
 * - Path gate on visibleRoot / writeRoot (cwd ≠ sandbox)
 * - Child env scrubbed via scrubEnvForChild
 * - Managed process group with SIGTERM→SIGKILL on cancel/timeout
 * - Large output spills to an artifact under writeRoot (does not refuse)
 * - isolationLevel is probed honestly (degraded when no kernel sandbox)
 */
export class SecureLocalExecutionEnv implements ExecutionEnv {
  readonly id: string;
  readonly isolationLevel: IsolationLevel;
  readonly isolation: IsolationProbe;
  cwd: string;

  private readonly visibleRoot: string;
  private readonly writeRoot: string;
  private readonly envAllowlist?: readonly string[];
  private readonly spillAfterBytes?: number;
  private readonly defaultTimeoutSec?: number;
  private readonly killGraceMs?: number;
  private readonly inner: NodeExecutionEnv;
  private readonly activePgids = new Set<number>();

  private constructor(opts: CtorOpts) {
    this.cwd = opts.cwd;
    this.visibleRoot = opts.visibleRoot;
    this.writeRoot = opts.writeRoot;
    this.isolation = opts.isolation;
    this.isolationLevel = opts.isolation.isolationLevel;
    this.inner = opts.inner;
    this.id = `exodus-secure:${opts.visibleRoot}`;
    if (opts.envAllowlist !== undefined) this.envAllowlist = opts.envAllowlist;
    if (opts.spillAfterBytes !== undefined) this.spillAfterBytes = opts.spillAfterBytes;
    if (opts.defaultTimeoutSec !== undefined) this.defaultTimeoutSec = opts.defaultTimeoutSec;
    if (opts.killGraceMs !== undefined) this.killGraceMs = opts.killGraceMs;
  }

  static async create(options: SecureLocalEnvOptions): Promise<SecureLocalExecutionEnv> {
    const isolation = probeIsolation();
    const writeRoot = options.writeRoot ?? options.visibleRoot;
    const { visibleReal, writeReal } = await assertWriteRootInsideVisible(
      options.visibleRoot,
      writeRoot,
    );
    const cwdReal = await resolveContainedPath(visibleReal, options.cwd);
    const inner = new NodeExecutionEnv({ cwd: visibleReal });
    const ctor: CtorOpts = {
      cwd: cwdReal,
      visibleRoot: visibleReal,
      writeRoot: writeReal,
      isolation,
      inner,
    };
    if (options.envAllowlist !== undefined) ctor.envAllowlist = options.envAllowlist;
    if (options.spillAfterBytes !== undefined) ctor.spillAfterBytes = options.spillAfterBytes;
    if (options.defaultTimeoutSec !== undefined) {
      ctor.defaultTimeoutSec = options.defaultTimeoutSec;
    }
    if (options.killGraceMs !== undefined) ctor.killGraceMs = options.killGraceMs;
    return new SecureLocalExecutionEnv(ctor);
  }

  get visibleSandboxRoot(): string {
    return this.visibleRoot;
  }

  get writeSandboxRoot(): string {
    return this.writeRoot;
  }

  private async gateRead(userPath: string): Promise<Result<string, FileError>> {
    try {
      return ok(await resolveContainedPath(this.visibleRoot, userPath));
    } catch (error) {
      return err(toFileErr(error, userPath));
    }
  }

  private async gateWrite(userPath: string): Promise<Result<string, FileError>> {
    try {
      return ok(await resolveContainedPath(this.writeRoot, userPath));
    } catch (error) {
      return err(toFileErr(error, userPath));
    }
  }

  async absolutePath(path: string, context: Context): Promise<Result<string, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.absolutePath(gated.value, context);
  }

  async joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
    return this.inner.joinPath(parts, context);
  }

  async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.readTextFile(gated.value, context);
  }

  async openTextLineReader(
    path: string,
    context: Context,
  ): Promise<Result<TextLineReader, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.openTextLineReader(gated.value, context);
  }

  async readTextLines(
    path: string,
    options: { maxLines?: number } | undefined,
    context: Context,
  ): Promise<Result<string[], FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.readTextLines(gated.value, options, context);
  }

  async readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.readBinaryFile(gated.value, context);
  }

  async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.openBinaryReader(gated.value, options, context);
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.writeFile(gated.value, content, context);
  }

  async appendFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.appendFile(gated.value, content, context);
  }

  async truncateFile(
    path: string,
    size: number,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.truncateFile(gated.value, size, context);
  }

  async flushFile(path: string, context: Context): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.flushFile(gated.value, context);
  }

  async renameFile(
    sourcePath: string,
    destinationPath: string,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const src = await this.gateWrite(sourcePath);
    if (!src.ok) return src;
    const dst = await this.gateWrite(destinationPath);
    if (!dst.ok) return dst;
    return this.inner.renameFile(src.value, dst.value, context);
  }

  async fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.fileInfo(gated.value, context);
  }

  async listDir(path: string, context: Context): Promise<Result<FileInfo[], FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.listDir(gated.value, context);
  }

  async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.openDirReader(gated.value, context);
  }

  async canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.canonicalPath(gated.value, context);
  }

  async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const gated = await this.gateRead(path);
    if (!gated.ok) return gated;
    return this.inner.exists(gated.value, context);
  }

  async createDir(
    path: string,
    options: { recursive?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.createDir(gated.value, options, context);
  }

  async remove(
    path: string,
    options: { recursive?: boolean; force?: boolean } | undefined,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const gated = await this.gateWrite(path);
    if (!gated.ok) return gated;
    return this.inner.remove(gated.value, options, context);
  }

  async createTempDir(
    prefix: string | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    void context;
    try {
      const base = join(this.writeRoot, ".exodus-tmp");
      await mkdir(base, { recursive: true });
      const dir = await mkdtemp(join(base, prefix ?? "tmp-"));
      return ok(dir);
    } catch (error) {
      return err(toFileErr(error));
    }
  }

  async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    context: Context,
  ): Promise<Result<string, FileError>> {
    const dir = await this.createTempDir("tmp-", context);
    if (!dir.ok) return dir;
    const filePath = join(
      dir.value,
      `${options?.prefix ?? ""}${randomUUID()}${options?.suffix ?? ""}`,
    );
    try {
      await writeFile(filePath, "");
      return ok(filePath);
    } catch (error) {
      return err(toFileErr(error, filePath));
    }
  }

  async watch(
    targets: readonly WatchTarget[],
    onChange: (change: WatchChange) => void,
    context: Context,
  ): Promise<Result<FileWatcher, FileError>> {
    const gatedTargets: WatchTarget[] = [];
    for (const t of targets) {
      const gated = await this.gateRead(t.path);
      if (!gated.ok) return gated;
      gatedTargets.push({ ...t, path: gated.value });
    }
    return this.inner.watch(gatedTargets, onChange, context);
  }

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    if (this.isolationLevel === "unsupported") {
      return err(
        new ExecutionError(
          "shell_unavailable",
          `secure local env isolationLevel=unsupported (${this.isolation.reasons.join("; ")})`,
        ),
      );
    }

    let cwd: string;
    try {
      cwd = options?.cwd
        ? await resolveContainedPath(this.visibleRoot, options.cwd)
        : this.cwd;
      cwd = await resolveContainedPath(this.visibleRoot, cwd);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      return err(new ExecutionError("spawn_error", `cwd escapes sandbox: ${msg}`));
    }

    const timeoutSec = options?.timeout ?? this.defaultTimeoutSec;
    let timeoutMs: number | undefined;
    if (timeoutSec !== undefined) {
      if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) {
        return err(
          new ExecutionError("timeout", "Invalid timeout: must be a finite number of seconds"),
        );
      }
      timeoutMs = timeoutSec * 1000;
    }

    const spillDir = join(this.writeRoot, ".exodus-spill");
    try {
      await mkdir(spillDir, { recursive: true });
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      return err(new ExecutionError("spawn_error", cause.message, cause));
    }

    const overlay = options?.env;
    const signal = context.abortSignal;
    const req: ManagedSpawnRequest = {
      command,
      cwd,
      spillAfterBytes: options?.spill?.afterBytes ?? this.spillAfterBytes ?? 256 * 1024,
      spillDir,
    };
    if (this.envAllowlist !== undefined) {
      (req as { envAllowlist?: readonly string[] }).envAllowlist = this.envAllowlist;
    }
    if (overlay !== undefined) {
      (req as { envOverlay?: Record<string, string> }).envOverlay = overlay;
    }
    if (timeoutMs !== undefined) {
      (req as { timeoutMs?: number }).timeoutMs = timeoutMs;
    }
    if (signal !== undefined) {
      (req as { signal?: AbortSignal }).signal = signal;
    }
    if (this.killGraceMs !== undefined) {
      (req as { killGraceMs?: number }).killGraceMs = this.killGraceMs;
    }

    let result;
    try {
      result = await spawnManaged(req);
    } catch (error) {
      const cause = error instanceof Error ? error : new Error(String(error));
      return err(new ExecutionError("spawn_error", cause.message, cause));
    }

    if (result.pgid !== undefined) {
      this.activePgids.add(result.pgid);
      this.activePgids.delete(result.pgid);
    }

    if (options?.onOutput) {
      const text = Buffer.concat([result.stdout, result.stderr]).toString("utf8");
      if (text.length > 0) {
        try {
          options.onOutput(text, context, { stream: "stdout" });
        } catch (error) {
          const cause = error instanceof Error ? error : new Error(String(error));
          return err(new ExecutionError("callback_error", cause.message, cause));
        }
      }
    }

    if (result.disposition.kind === "interrupted") {
      const code = result.disposition.reason === "timeout" ? "timeout" : "aborted";
      const message =
        result.disposition.reason === "timeout" ? `timeout:${timeoutSec}` : "aborted";
      const ex = new ExecutionError(code, message);
      if (result.spillPath) ex.spillPath = result.spillPath;
      return err(ex);
    }

    if (result.disposition.kind === "unknown") {
      const ex = new ExecutionError(
        "unknown",
        `command disposition unknown (${result.disposition.reason}); no fabricated exit code`,
      );
      if (result.spillPath) ex.spillPath = result.spillPath;
      return err(ex);
    }

    const value: ShellExecResult = { exitCode: result.disposition.exitCode };
    if (result.spillPath) value.spillPath = result.spillPath;
    return ok(value);
  }

  async cleanup(context: Context): Promise<void> {
    for (const pgid of this.activePgids) {
      try {
        process.kill(-pgid, "SIGKILL");
      } catch {
        try {
          process.kill(pgid, "SIGKILL");
        } catch {
          // gone
        }
      }
    }
    this.activePgids.clear();
    await this.inner.cleanup(context);
  }
}

/**
 * Factory for HarnessOptions.env — secure local env (path gate + scrub + process group).
 * Replaces the thin NodeExecutionEnv-only factory from the adapter slice.
 */
export function createSecureEnvFactory(
  rootCwd: string,
  options?: Omit<SecureLocalEnvOptions, "cwd" | "visibleRoot"> & {
    visibleRoot?: string;
  },
) {
  const visibleRoot = options?.visibleRoot ?? rootCwd;
  return async (target: EnvTarget, _context: Context): Promise<ExecutionEnv> => {
    const cwd = target.cwd ?? rootCwd;
    const createOpts: SecureLocalEnvOptions = {
      cwd,
      visibleRoot,
      writeRoot: options?.writeRoot ?? visibleRoot,
    };
    if (options?.envAllowlist !== undefined) createOpts.envAllowlist = options.envAllowlist;
    if (options?.spillAfterBytes !== undefined) {
      createOpts.spillAfterBytes = options.spillAfterBytes;
    }
    if (options?.defaultTimeoutSec !== undefined) {
      createOpts.defaultTimeoutSec = options.defaultTimeoutSec;
    }
    if (options?.killGraceMs !== undefined) createOpts.killGraceMs = options.killGraceMs;
    return SecureLocalExecutionEnv.create(createOpts);
  };
}

export type { IsolationLevel, IsolationProbe };
