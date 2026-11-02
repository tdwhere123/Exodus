import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ensureLocalAuth,
  generateLocalAuthToken,
  rotateLocalAuth,
  tokensEqual,
} from "./token.js";

test("local auth token is unguessable, persisted mode 0600, and rotatable", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-auth-"));
  try {
    const file = path.join(dir, "local-auth.json");
    const a = ensureLocalAuth(file);
    assert.equal(a.ok, true);
    assert.ok(a.ok && a.value.token.length >= 32);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const again = ensureLocalAuth(file);
    assert.equal(again.ok && again.value.token, a.ok && a.value.token);
    const rotated = rotateLocalAuth(file);
    assert.equal(rotated.ok, true);
    assert.notEqual(rotated.ok && rotated.value.token, a.ok && a.value.token);
    const raw = readFileSync(file, "utf8");
    assert.match(raw, /"version":\s*1/);
    assert.equal(tokensEqual(generateLocalAuthToken(), generateLocalAuthToken()), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
