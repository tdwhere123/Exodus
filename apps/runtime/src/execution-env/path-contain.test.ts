import assert from "node:assert/strict";
import { mkdir, symlink, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mkdtemp } from "node:fs/promises";
import {
  PathEscapeError,
  isPathInsideRoot,
  resolveContainedPath,
} from "./path-contain.js";

async function makeSandbox(): Promise<{ root: string; outside: string }> {
  const base = await mkdtemp(join(tmpdir(), "path-gate-"));
  const root = join(base, "sandbox");
  const outside = join(base, "outside");
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "inside.txt"), "ok");
  await writeFile(join(outside, "secret.txt"), "no");
  return { root: await realpath(root), outside: await realpath(outside) };
}

test("resolveContainedPath accepts a file inside the root", async () => {
  const { root } = await makeSandbox();
  const resolved = await resolveContainedPath(root, "inside.txt");
  assert.equal(resolved, join(root, "inside.txt"));
});

test("resolveContainedPath rejects lexical traversal with parent segments", async () => {
  const { root } = await makeSandbox();
  await assert.rejects(
    () => resolveContainedPath(root, "../outside/secret.txt"),
    (err: unknown) => err instanceof PathEscapeError,
  );
});

test("resolveContainedPath rejects absolute paths outside the root", async () => {
  const { root, outside } = await makeSandbox();
  await assert.rejects(
    () => resolveContainedPath(root, join(outside, "secret.txt")),
    (err: unknown) => err instanceof PathEscapeError,
  );
});

test("resolveContainedPath rejects a symlink that points outside the root", async () => {
  const { root, outside } = await makeSandbox();
  const link = join(root, "escape-link");
  await symlink(join(outside, "secret.txt"), link);
  await assert.rejects(
    () => resolveContainedPath(root, "escape-link"),
    (err: unknown) => err instanceof PathEscapeError,
  );
});

test("resolveContainedPath rejects a directory symlink escape", async () => {
  const { root, outside } = await makeSandbox();
  const link = join(root, "out-dir");
  await symlink(outside, link);
  await assert.rejects(
    () => resolveContainedPath(root, "out-dir/secret.txt"),
    (err: unknown) => err instanceof PathEscapeError,
  );
});

test("isPathInsideRoot treats the root itself as inside", () => {
  assert.equal(isPathInsideRoot("/tmp/a", "/tmp/a"), true);
  assert.equal(isPathInsideRoot("/tmp/a", "/tmp/a/b"), true);
  assert.equal(isPathInsideRoot("/tmp/a", "/tmp/ab"), false);
});
