// @effect-diagnostics nodeBuiltinImport:off - This host-side verifier uses Linux tracing and native SQLite lock probes.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
// oxlint-disable-next-line exodus/namespace-node-imports -- Node 24 native ESM exposes EventEmitter methods on the default process export, not the module namespace.
import NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

import { isMissingPath, protectedHomeNames, resolveLauncherConfig } from "./launcherConfig.ts";

const LOOPBACK = "127.0.0.1";
const DESCRIPTOR_PATH = "/.well-known/t3/environment";
const LAUNCHER = NodePath.join(import.meta.dirname, "start-exodus-wsl2.sh");
const STRACE = "/usr/bin/strace";

export function snapshotDecoy(root: string) {
  const snapshot = (path: string) => {
    const absolute = NodePath.join(root, path);
    const stat = NodeFS.lstatSync(absolute, { bigint: true, throwIfNoEntry: false });
    if (stat === undefined) return undefined;
    return {
      inode: stat.ino,
      mode: stat.mode,
      modified: stat.mtimeNs,
      changed: stat.ctimeNs,
      contents: stat.isFile() ? NodeFS.readFileSync(absolute).toString("base64") : undefined,
    };
  };

  const rootState = NodeFS.lstatSync(root, { throwIfNoEntry: false });
  const entries = rootState?.isDirectory()
    ? NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
    : [];
  return new Map([".", ...entries.sort()].map((path) => [path, snapshot(path)] as const));
}

export function diffDecoy(
  before: ReturnType<typeof snapshotDecoy>,
  after: typeof before,
): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => {
    const previous = before.get(path);
    const current = after.get(path);
    return (
      previous?.inode !== current?.inode ||
      previous?.mode !== current?.mode ||
      previous?.modified !== current?.modified ||
      previous?.changed !== current?.changed ||
      previous?.contents !== current?.contents
    );
  });
}

const protectedPath = /["</]\.(?:t3|pi|codex|claude|env(?:\.[^"/>]+)?)(?=["/>])/;
const metadataCall =
  /^\s*(?:\d+\s+)?(?:statx?|lstat|stat64|lstat64|newfstatat|fstatat64|readlink(?:at)?)\(/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function inspectProtectedTrace(trace: string, home: string) {
  const decoyRoots = protectedHomeNames.map((name) => JSON.stringify(NodePath.join(home, name)));
  const isolatedPrefix = escapeRegExp(`${home}/.exodus/`);
  const isolatedPathToken = new RegExp(
    `(?:"${isolatedPrefix}[^"]*"|<${isolatedPrefix}[^>]*>)`,
    "g",
  );
  let metadataProbes = 0;
  const violations: string[] = [];
  for (const line of trace.split("\n")) {
    // Strip isolated EXODUS_HOME tokens (excluding traversal) so dual-path calls still trigger checks.
    const sanitized = line.replace(isolatedPathToken, (match) =>
      match.includes("..") ? match : '"<isolated>"',
    );
    if (!protectedPath.test(sanitized)) continue;
    const root = decoyRoots.find((path) => sanitized.includes(path));
    // The server canonicalizes protected roots before accepting its own data directory.
    if (root && metadataCall.test(sanitized) && !protectedPath.test(sanitized.replace(root, ""))) {
      metadataProbes++;
      continue;
    }
    violations.push(line);
  }
  return { metadataProbes, violations };
}

async function bindHighPort(onConnection?: () => void) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const port = NodeCrypto.randomInt(49_152, 65_536);
    const server = NodeNet.createServer((socket) => {
      onConnection?.();
      socket.destroy();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, LOOPBACK, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return { server, port };
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
    }
  }
  throw new Error("Could not reserve a free high loopback port.");
}

function closeListener(server: NodeNet.Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function prepareEnvironment(home: string, exodusHome: string, port: number) {
  const shell = NodePath.join(exodusHome, "login-shell");
  const temp = NodePath.join(exodusHome, "tmp");
  const xdg = NodePath.join(exodusHome, "xdg");
  const xdgRuntime = NodePath.join(xdg, "runtime");
  await NodeFSP.mkdir(temp, { recursive: true });
  await NodeFSP.mkdir(xdgRuntime, { recursive: true, mode: 0o700 });
  // Satisfy server PATH hydration without loading operating-system or user profiles.
  await NodeFSP.writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$2"\n', { mode: 0o700 });
  return {
    HOME: home,
    SHELL: shell,
    PATH: `${NodePath.dirname(NodeProcess.execPath)}:/usr/bin:/bin`,
    TMPDIR: temp,
    XDG_CACHE_HOME: NodePath.join(xdg, "cache"),
    XDG_CONFIG_HOME: NodePath.join(xdg, "config"),
    XDG_DATA_HOME: NodePath.join(xdg, "data"),
    XDG_RUNTIME_DIR: xdgRuntime,
    XDG_STATE_HOME: NodePath.join(xdg, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    UV_USE_IO_URING: "0",
    EXODUS_HOME: exodusHome,
    EXODUS_PORT: String(port),
    EXODUS_HOST: LOOPBACK,
    EXODUS_TELEMETRY_ENABLED: "false",
  };
}

async function seedDecoys(home: string, sentinelPort: number) {
  const decoy = NodePath.join(home, ".t3");
  const state = NodePath.join(decoy, "userdata");
  const decoyPi = NodePath.join(home, ".pi");
  await NodeFSP.mkdir(state, { recursive: true });
  await NodeFSP.mkdir(decoyPi);
  await NodeFSP.writeFile(NodePath.join(decoy, "canary"), "synthetic coexistence canary\n");
  await NodeFSP.writeFile(NodePath.join(decoyPi, "canary"), "synthetic Pi canary\n");
  await NodeFSP.writeFile(NodePath.join(state, "statev2.sqlite"), "synthetic state sentinel\n");
  await NodeFSP.writeFile(
    NodePath.join(state, "server-runtime.json"),
    JSON.stringify({
      version: 1,
      pid: NodeProcess.pid,
      port: sentinelPort,
      origin: `http://${LOOPBACK}:${sentinelPort}`,
      startedAt: "2025-01-01T00:00:00.000Z",
    }),
  );
  return [decoy, decoyPi].map((root) => ({ root, before: snapshotDecoy(root) }));
}

function startTracedServer(env: NodeJS.ProcessEnv, cwd: string, tracePath: string) {
  // -D keeps the tracee as the direct child and preserves its PID across both exec calls.
  const child = NodeChildProcess.spawn(
    STRACE,
    [
      "-D",
      "-f",
      "-y",
      "-s",
      "4096",
      "-e",
      "trace=%file,getdents64",
      "-o",
      tracePath,
      "--",
      LAUNCHER,
    ],
    { cwd, env, stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  let spawnError: Error | undefined;
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4_096);
  });
  child.on("error", (error) => {
    spawnError = error;
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const diagnostics = () => spawnError?.message || stderr.trim() || "No child diagnostics.";
  return { child, closed, diagnostics, spawnError: () => spawnError };
}

function requestReadiness(port: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const request = NodeHttp.get(
      {
        host: LOOPBACK,
        port,
        path: DESCRIPTOR_PATH,
        agent: false,
        signal: AbortSignal.any([signal, AbortSignal.timeout(1_000)]),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode === 200);
      },
    );
    request.once("error", () => resolve(false));
  });
}

async function waitForReadiness(
  server: ReturnType<typeof startTracedServer>,
  runtimePath: string,
  port: number,
  signal: AbortSignal,
): Promise<void> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
  while (!deadline.aborted) {
    const { child } = server;
    if (server.spawnError() || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Exodus exited before readiness. ${server.diagnostics()}`);
    }
    const json = await NodeFSP.readFile(runtimePath, "utf8").catch((error: unknown) => {
      if (isMissingPath(error)) return undefined;
      throw error;
    });
    if (json !== undefined) {
      const runtime: unknown = JSON.parse(json);
      NodeAssert.ok(
        runtime &&
          typeof runtime === "object" &&
          "pid" in runtime &&
          "port" in runtime &&
          "ownerId" in runtime,
        "Invalid Exodus runtime metadata.",
      );
      NodeAssert.equal(
        runtime.pid,
        child.pid,
        "The runtime record must belong to the spawned child.",
      );
      NodeAssert.equal(runtime.port, port, "The runtime record must use the reserved Exodus port.");
      NodeAssert.ok(
        typeof runtime.ownerId === "string" && runtime.ownerId.length > 0,
        "Runtime ownership is missing.",
      );
      if (await requestReadiness(port, deadline)) return;
    }
    await NodeTimersPromises.setTimeout(100, undefined, { signal: deadline }).catch(
      (error: unknown) => {
        if (!deadline.aborted) throw error;
      },
    );
  }
  signal.throwIfAborted();
  throw new Error(`Exodus readiness timed out. ${server.diagnostics()}`);
}

async function waitForClose(server: ReturnType<typeof startTracedServer>, ms: number) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      server.closed,
      NodeTimersPromises.setTimeout(ms, undefined, { signal: timer.signal }),
    ]);
  } finally {
    timer.abort();
  }
}

async function stopServer(server: ReturnType<typeof startTracedServer>) {
  const { child } = server;
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  // File-syscall tracing can leave the server in uninterruptible sleep until those calls return.
  const exit = await waitForClose(server, 45_000);
  if (exit) return exit;
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  if (!(await waitForClose(server, 5_000))) child.stderr.destroy();
  throw new Error(`Exodus did not close after SIGTERM. ${server.diagnostics()}`);
}

function assertLockHeld(path: string): void {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true, timeout: 0 });
  try {
    NodeAssert.throws(
      () => db.prepare("SELECT 1 FROM sqlite_schema").get(),
      (error: unknown) => error instanceof Error && "errcode" in error && error.errcode === 5,
      "The live server must hold its SQLite ownership lock exclusively.",
    );
  } finally {
    db.close();
  }
}

function assertLockReleased(path: string, before: NodeFS.BigIntStats): void {
  const after = NodeFS.statSync(path, { bigint: true });
  NodeAssert.equal(after.ino, before.ino, "The ownership file must survive shutdown.");
  NodeAssert.equal(after.dev, before.dev, "The ownership file must survive shutdown.");
  const db = new NodeSqlite.DatabaseSync(path, { timeout: 0 });
  try {
    db.exec("BEGIN EXCLUSIVE; ROLLBACK;");
  } finally {
    db.close();
  }
}

async function verifyWithSentinel(home: string, sentinelPort: number, signal: AbortSignal) {
  const exodusHome = NodePath.join(home, ".exodus");
  const decoys = await seedDecoys(home, sentinelPort);
  const reservation = await bindHighPort();
  const { port } = reservation;
  const env = await prepareEnvironment(home, exodusHome, port).finally(() =>
    closeListener(reservation.server),
  );
  const config = resolveLauncherConfig({ env, cwd: exodusHome, node: NodeProcess.execPath });
  const [node, bundle] = config.command;
  for (const path of [node, bundle, LAUNCHER]) {
    if (
      protectedPath.test(JSON.stringify(path)) ||
      protectedPath.test(JSON.stringify(NodeFS.realpathSync.native(path)))
    ) {
      throw new Error(
        "Run from a built checkout with Node and server files outside protected homes.",
      );
    }
  }
  const tracePath = NodePath.join(exodusHome, "coexistence.strace");
  signal.throwIfAborted();
  const server = startTracedServer(env, exodusHome, tracePath);
  let shutdown: ReturnType<typeof stopServer> | undefined;
  const stop = () => (shutdown ??= stopServer(server));
  try {
    await waitForReadiness(server, config.paths.runtime, port, signal);
    NodeAssert.ok(NodeFS.statSync(config.paths.database).isFile());
    const lock = NodeFS.statSync(config.paths.ownershipLock, { bigint: true });
    assertLockHeld(config.paths.ownershipLock);
    const exit = await stop();
    // Effect runMain interrupts on SIGTERM without InterruptExitCode, so teardown exits 130.
    NodeAssert.deepEqual(exit, { code: 130, signal: null }, server.diagnostics());
    NodeAssert.equal(
      NodeFS.lstatSync(config.paths.runtime, { throwIfNoEntry: false }),
      undefined,
      "Runtime metadata survived shutdown.",
    );
    assertLockReleased(config.paths.ownershipLock, lock);
  } finally {
    await stop();
  }

  const trace = await NodeFSP.readFile(tracePath, "utf8");
  NodeAssert.ok(
    trace.includes(`execve(${JSON.stringify(LAUNCHER)}`),
    "Missing launcher syscall trace.",
  );
  const { metadataProbes, violations } = inspectProtectedTrace(trace, home);
  NodeAssert.deepEqual(violations.slice(0, 10), [], "Unexpected syscalls against protected paths.");
  for (const { root, before } of decoys) {
    NodeAssert.deepEqual(diffDecoy(before, snapshotDecoy(root)), [], `Decoy changed at ${root}.`);
  }
  NodeAssert.deepEqual((await NodeFSP.readdir(home)).sort(), [".exodus", ".pi", ".t3"]);
  return { port, metadataProbes };
}

async function main(signal: AbortSignal): Promise<void> {
  if (!NodeFS.existsSync(STRACE)) {
    throw new Error(`Install strace at ${STRACE} before running this verifier.`);
  }
  const home = await NodeFSP.mkdtemp("/tmp/exodus-coexistence-");
  try {
    let sentinelConnections = 0;
    const sentinel = await bindHighPort(() => sentinelConnections++);
    try {
      const { port, metadataProbes } = await verifyWithSentinel(home, sentinel.port, signal);
      signal.throwIfAborted();
      NodeAssert.equal(sentinelConnections, 0, "The decoy listener received a connection.");
      NodeProcess.stdout.write(
        `Exodus ready on ${port}. Clean SIGTERM and ownership release verified.\n`,
      );
      NodeProcess.stdout.write(
        `Decoys unchanged. No sentinel connections. Counted ${metadataProbes} protected root metadata probes.\n`,
      );
    } finally {
      await closeListener(sentinel.server);
    }
  } finally {
    await NodeFSP.rm(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const stop = new AbortController();
  const interrupt = () => stop.abort(new Error("Coexistence verification interrupted."));
  NodeProcess.on("SIGTERM", interrupt).on("SIGINT", interrupt);
  try {
    await main(stop.signal);
  } catch (error) {
    NodeProcess.stderr.write(
      `Exodus coexistence: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    NodeProcess.exitCode = 1;
  } finally {
    NodeProcess.off("SIGTERM", interrupt).off("SIGINT", interrupt);
  }
}
