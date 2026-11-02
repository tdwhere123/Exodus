import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isPidAlive, spawnManaged } from "./managed-process.js";

const linuxOnly = process.platform === "linux" ? test : test.skip;

linuxOnly("spawnManaged runs a real command successfully", async () => {
  const result = await spawnManaged({
    command: ["echo", "hello-secure-env"],
    cwd: process.cwd(),
  });
  assert.equal(result.disposition.kind, "completed");
  if (result.disposition.kind === "completed") {
    assert.equal(result.disposition.exitCode, 0);
  }
  assert.match(result.stdout.toString("utf8"), /hello-secure-env/);
});

linuxOnly("spawnManaged times out without fabricating success", async () => {
  const result = await spawnManaged({
    command: ["sleep", "30"],
    cwd: process.cwd(),
    timeoutMs: 200,
    killGraceMs: 50,
  });
  assert.equal(result.disposition.kind, "interrupted");
  if (result.disposition.kind === "interrupted") {
    assert.equal(result.disposition.reason, "timeout");
  }
});

linuxOnly("spawnManaged cancel kills the process group and leaves unrelated pids alive", async () => {
  const unrelated = spawn("sleep", ["60"], {
    detached: true,
    stdio: "ignore",
  });
  assert.ok(unrelated.pid);
  unrelated.unref();

  const ac = new AbortController();
  const run = spawnManaged({
    command: ["/bin/sh", "-c", "sleep 60 & wait"],
    cwd: process.cwd(),
    signal: ac.signal,
    killGraceMs: 80,
  });

  // Give the managed group time to start.
  await new Promise((r) => setTimeout(r, 150));
  ac.abort();
  const result = await run;

  assert.equal(result.disposition.kind, "interrupted");
  if (result.disposition.kind === "interrupted") {
    assert.equal(result.disposition.reason, "cancel");
  }

  // Unrelated sleep must still be alive.
  assert.equal(isPidAlive(unrelated.pid!), true, "unrelated pid was killed");
  try {
    process.kill(unrelated.pid!, "SIGKILL");
  } catch {
    // ignore
  }
});

linuxOnly("spawnManaged spills oversized output to an artifact instead of refusing", async () => {
  const spillDir = await mkdtemp(join(tmpdir(), "spill-"));
  const result = await spawnManaged({
    command: ["sh", "-c", "python3 -c \"print('x'*10000)\""],
    cwd: process.cwd(),
    spillAfterBytes: 100,
    spillDir,
  });
  assert.equal(result.disposition.kind, "completed");
  assert.ok(result.spillPath, "expected spill artifact path");
  const spilled = await readFile(result.spillPath!, "utf8");
  assert.ok(spilled.length > 100);
});

linuxOnly("spawnManaged scrubs model credential env by default", async () => {
  const result = await spawnManaged({
    command: ["sh", "-c", "printf '%s' \"${OPENAI_API_KEY-}\""],
    cwd: process.cwd(),
    env: { ...process.env, OPENAI_API_KEY: "sk-should-not-leak" },
  });
  assert.equal(result.disposition.kind, "completed");
  assert.equal(result.stdout.toString("utf8"), "");
});
