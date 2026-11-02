import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { clearGlobalStop, readGlobalStop, writeGlobalStop } from "./global-stop.js";

test("global stop write/read/clear round-trip", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-stop-"));
  const file = path.join(dir, "global-stop.json");
  try {
    assert.equal(readGlobalStop(file).stopped, false);
    const written = writeGlobalStop(file, "unit");
    assert.equal(written.ok, true);
    const read = readGlobalStop(file);
    assert.equal(read.stopped, true);
    if (read.stopped) {
      assert.equal(read.doc.reason, "unit");
    }
    const cleared = clearGlobalStop(file);
    assert.equal(cleared.ok, true);
    assert.equal(readGlobalStop(file).stopped, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
