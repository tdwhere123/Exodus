import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import { SecureLocalExecutionEnv, createSecureEnvFactory } from "./secure-env.js";
import { createNodeEnvFactory } from "./policy-env.js";

async function sandboxFixture() {
  const base = await mkdtemp(join(tmpdir(), "secure-env-"));
  const root = join(base, "vis");
  const outside = join(base, "out");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "note.txt"), "inside");
  await writeFile(join(outside, "secret.txt"), "secret");
  const rootReal = await realpath(root);
  const outsideReal = await realpath(outside);
  return { base, root: rootReal, outside: outsideReal };
}

const linuxOnly = process.platform === "linux" ? test : test.skip;

linuxOnly("secure env runs a real command inside the sandbox cwd", async () => {
  const { root } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  assert.equal(env.isolationLevel, "degraded");
  const result = await env.exec(["/bin/echo", "pong"], undefined, BACKGROUND_CONTEXT);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.exitCode, 0);
});

linuxOnly("secure env rejects read path escape via parent segments", async () => {
  const { root } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  const result = await env.readTextFile("../out/secret.txt", BACKGROUND_CONTEXT);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "permission_denied");
});

linuxOnly("secure env rejects symlink that escapes the visible root", async () => {
  const { root, outside } = await sandboxFixture();
  await symlink(join(outside, "secret.txt"), join(root, "leak"));
  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  const result = await env.readTextFile("leak", BACKGROUND_CONTEXT);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "permission_denied");
});

linuxOnly("secure env rejects write outside writeRoot", async () => {
  const { root, outside } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  const result = await env.writeFile(join(outside, "x.txt"), "nope", BACKGROUND_CONTEXT);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "permission_denied");
});

linuxOnly("secure env exec cwd escape fails", async () => {
  const { root, outside } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({ cwd: root, visibleRoot: root });
  const result = await env.exec(["/bin/true"], { cwd: outside }, BACKGROUND_CONTEXT);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "spawn_error");
});

linuxOnly("secure env timeout returns ExecutionError without a fabricated exitCode", async () => {
  const { root } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({
    cwd: root,
    visibleRoot: root,
    killGraceMs: 50,
  });
  const result = await env.exec(["sleep", "30"], { timeout: 0.2 }, BACKGROUND_CONTEXT);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.error.code, "timeout");
    assert.equal("exitCode" in result.error, false);
  }
});

linuxOnly("secure env cancel does not kill an unrelated process", async () => {
  const { spawn } = await import("node:child_process");
  const { isPidAlive } = await import("../execution-env/managed-process.js");
  const { root } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({
    cwd: root,
    visibleRoot: root,
    killGraceMs: 80,
  });

  const unrelated = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
  assert.ok(unrelated.pid);
  unrelated.unref();

  const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
  const pending = env.exec(["/bin/sh", "-c", "sleep 60"], undefined, context);
  await new Promise((r) => setTimeout(r, 150));
  cancel();
  const result = await pending;
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, "aborted");
  assert.equal(isPidAlive(unrelated.pid!), true);
  try {
    process.kill(unrelated.pid!, "SIGKILL");
  } catch {
    // ignore
  }
});

linuxOnly("secure env spills large output to an artifact under writeRoot", async () => {
  const { root } = await sandboxFixture();
  const env = await SecureLocalExecutionEnv.create({
    cwd: root,
    visibleRoot: root,
    spillAfterBytes: 64,
  });
  const result = await env.exec(
    ["sh", "-c", "python3 -c \"print('y'*8000)\""],
    undefined,
    BACKGROUND_CONTEXT,
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.ok(result.value.spillPath);
    assert.ok(result.value.spillPath!.startsWith(root));
  }
});

linuxOnly("createNodeEnvFactory returns a SecureLocalExecutionEnv with degraded isolation", async () => {
  const { root } = await sandboxFixture();
  const factory = createNodeEnvFactory(root);
  const env = await factory(
    { conversationId: 1 as never, cwd: root, read: {} as never },
    BACKGROUND_CONTEXT,
  );
  assert.ok(env instanceof SecureLocalExecutionEnv);
  assert.equal((env as SecureLocalExecutionEnv).isolationLevel, "degraded");
  assert.equal(env.cwd, root);
});

linuxOnly("createSecureEnvFactory wires the same secure env", async () => {
  const { root } = await sandboxFixture();
  const factory = createSecureEnvFactory(root);
  const env = await factory(
    { conversationId: 1 as never, cwd: root, read: {} as never },
    BACKGROUND_CONTEXT,
  );
  assert.ok(env instanceof SecureLocalExecutionEnv);
});
