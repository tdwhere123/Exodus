import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { initProfile } from "./init.js";
import { openProfile } from "./open.js";
import { profilePaths } from "./paths.js";

test("openProfile refuses missing and corrupt markers without repair", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-profile-"));
  try {
    const missingDir = path.join(dir, "absent");
    const missing = openProfile(missingDir);
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.code, "STORAGE_UNAVAILABLE");
    }
    assert.equal(existsSync(path.join(missingDir, "data-version.json")), false);

    assert.equal(initProfile(dir).ok, true);
    const ok = openProfile(dir);
    assert.equal(ok.ok, true);

    const paths = profilePaths(dir);
    writeFileSync(paths.dataVersion, "broken", "utf8");
    const before = readFileSync(paths.dataVersion, "utf8");
    const bad = openProfile(dir);
    assert.equal(bad.ok, false);
    if (!bad.ok) {
      assert.equal(bad.code, "STORAGE_UNAVAILABLE");
      assert.equal(bad.reason, "corrupt");
    }
    assert.equal(readFileSync(paths.dataVersion, "utf8"), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
