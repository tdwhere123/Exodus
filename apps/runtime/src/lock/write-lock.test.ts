import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { acquireWriteLock, inspectWriteLock } from "./write-lock.js";

test("acquireWriteLock is exclusive within one process identity check", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-lock-"));
  const lockPath = path.join(dir, "runtime.write.lock");
  try {
    const first = acquireWriteLock(lockPath);
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const second = acquireWriteLock(lockPath);
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.equal(second.code, "RESOURCE_LIMIT");

    const info = inspectWriteLock(lockPath);
    assert.equal(info.present, true);
    assert.equal(info.alive, true);
    assert.equal(info.holder?.pid, process.pid);

    first.release();
    const after = inspectWriteLock(lockPath);
    assert.equal(after.present, false);

    const third = acquireWriteLock(lockPath);
    assert.equal(third.ok, true);
    if (third.ok) third.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
