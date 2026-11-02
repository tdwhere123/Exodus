import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { scrubEnvForChild } from "../creds/scrub-env.js";
import {
  dispositionFromLiveOutcome,
  type ManagedCommandDisposition,
} from "./command-status.js";

export type ManagedSpawnRequest = {
  readonly command: string | readonly string[];
  readonly cwd: string;
  /** Base env before scrub; defaults to process.env. */
  readonly env?: NodeJS.ProcessEnv;
  /** Extra keys to keep after scrub (must already be present in env). */
  readonly envAllowlist?: readonly string[];
  /** Explicit env overlays applied after scrub (values only; still no secret keys unless allowlisted). */
  readonly envOverlay?: Record<string, string>;
  readonly timeoutMs?: number;
  /** Soft threshold: start spilling complete output to a file under spillDir. */
  readonly spillAfterBytes?: number;
  /** Directory that already passed write-root containment. */
  readonly spillDir?: string;
  readonly signal?: AbortSignal;
  /** Wait after SIGTERM before escalating to SIGKILL. */
  readonly killGraceMs?: number;
};

export type ManagedSpawnResult = {
  readonly disposition: ManagedCommandDisposition;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly combinedBytes: number;
  readonly spillPath?: string;
  readonly pid?: number;
  readonly pgid?: number;
};

const DEFAULT_KILL_GRACE_MS = 200;
const DEFAULT_SPILL_AFTER = 256 * 1024;

function buildArgv(command: string | readonly string[]): {
  program: string;
  args: string[];
  shell: boolean;
} {
  if (typeof command === "string") {
    return { program: "/bin/sh", args: ["-c", command], shell: true };
  }
  if (command.length === 0) {
    throw new Error("Empty argv: no program to run");
  }
  return { program: command[0]!, args: command.slice(1).map(String), shell: false };
}

function buildChildEnv(
  base: NodeJS.ProcessEnv | undefined,
  allowlist: readonly string[] | undefined,
  overlay: Record<string, string> | undefined,
): NodeJS.ProcessEnv {
  const scrubbed = scrubEnvForChild(base ?? process.env);
  if (allowlist) {
    const source = base ?? process.env;
    for (const key of allowlist) {
      if (source[key] !== undefined) scrubbed[key] = source[key];
    }
  }
  if (overlay) {
    for (const [k, v] of Object.entries(overlay)) {
      scrubbed[k] = v;
    }
  }
  return scrubbed;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Signal a process group (negative pid) on Linux. Falls back to the leader pid.
 * Never targets an unrelated pid the caller did not pass.
 */
export function signalProcessGroup(
  pgid: number,
  signal: NodeJS.Signals,
): { signaled: boolean; mode: "group" | "leader" | "gone" } {
  try {
    process.kill(-pgid, signal);
    return { signaled: true, mode: "group" };
  } catch {
    try {
      process.kill(pgid, signal);
      return { signaled: true, mode: "leader" };
    } catch {
      return { signaled: false, mode: "gone" };
    }
  }
}

async function escalateKill(pgid: number, graceMs: number): Promise<void> {
  signalProcessGroup(pgid, "SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!processAlive(pgid)) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  if (processAlive(pgid)) {
    signalProcessGroup(pgid, "SIGKILL");
  }
}

/**
 * Spawn a managed child in a new process group (Linux detached/setsid).
 * Cancel/timeout terminates the process group with SIGTERM then SIGKILL.
 * Oversized output spills to a file under spillDir — does not refuse the run.
 */
export async function spawnManaged(req: ManagedSpawnRequest): Promise<ManagedSpawnResult> {
  if (process.platform !== "linux") {
    throw new Error(`spawnManaged is Linux-only; platform=${process.platform}`);
  }
  const { program, args } = buildArgv(req.command);
  const env = buildChildEnv(req.env, req.envAllowlist, req.envOverlay);
  const killGraceMs = req.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const spillAfter = req.spillAfterBytes ?? DEFAULT_SPILL_AFTER;

  let spillPath: string | undefined;
  let spillStream: ReturnType<typeof createWriteStream> | undefined;
  let spilled = false;
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let combinedBytes = 0;

  if (req.spillDir) {
    await mkdir(req.spillDir, { recursive: true });
  }

  const ensureSpill = async (chunk: Buffer) => {
    if (!req.spillDir) return;
    if (!spillStream) {
      spillPath = join(req.spillDir, `spill-${randomUUID()}.log`);
      spillStream = createWriteStream(spillPath, { flags: "a" });
      for (const prior of stdoutChunks) spillStream.write(prior);
      for (const prior of stderrChunks) spillStream.write(prior);
      spilled = true;
    }
    spillStream.write(chunk);
  };

  const child: ChildProcess = spawn(program, args, {
    cwd: req.cwd,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const pid = child.pid;
  const pgid = pid;

  const onChunk = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
    combinedBytes += chunk.length;
    if (stream === "stdout") stdoutChunks.push(chunk);
    else stderrChunks.push(chunk);
    if (combinedBytes > spillAfter) {
      void ensureSpill(chunk);
    }
  };

  child.stdout?.on("data", onChunk("stdout"));
  child.stderr?.on("data", onChunk("stderr"));

  let timedOut = false;
  let aborted = false;
  let timeoutId: NodeJS.Timeout | undefined;
  let abortHandler: (() => void) | undefined;

  const kill = () => {
    if (pgid === undefined) return;
    void escalateKill(pgid, killGraceMs);
  };

  if (req.timeoutMs !== undefined && Number.isFinite(req.timeoutMs) && req.timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      timedOut = true;
      kill();
    }, req.timeoutMs);
  }

  if (req.signal) {
    abortHandler = () => {
      aborted = true;
      kill();
    };
    if (req.signal.aborted) abortHandler();
    else req.signal.addEventListener("abort", abortHandler, { once: true });
  }

  const waitExit = (): Promise<{ code: number | null; signal: NodeJS.Signals | null }> =>
    new Promise((resolveWait) => {
      child.once("error", () => resolveWait({ code: null, signal: null }));
      child.once("close", (code, signal) => resolveWait({ code, signal }));
    });

  try {
    const { code, signal } = await waitExit();
    if (spillStream) {
      await new Promise<void>((resolveClose) => {
        spillStream!.end(() => resolveClose());
      });
    }
    const disposition = dispositionFromLiveOutcome({
      exitCode: code,
      signal,
      timedOut,
      aborted,
    });
    const out: ManagedSpawnResult = {
      disposition,
      stdout: Buffer.concat(stdoutChunks),
      stderr: Buffer.concat(stderrChunks),
      combinedBytes,
    };
    if (spillPath && spilled) {
      (out as { spillPath?: string }).spillPath = spillPath;
    }
    if (typeof pid === "number") {
      (out as { pid?: number }).pid = pid;
      (out as { pgid?: number }).pgid = pid;
    }
    return out;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    if (req.signal && abortHandler) {
      req.signal.removeEventListener("abort", abortHandler);
    }
  }
}

/** Test helper: whether a pid still exists (signal 0). */
export function isPidAlive(pid: number): boolean {
  return processAlive(pid);
}
