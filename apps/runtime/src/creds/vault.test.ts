import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  deleteProviderSecret,
  getProviderSecret,
  putProviderSecret,
  readVault,
  redactSecrets,
} from "./vault.js";

test("vault stores secrets with mode 0600 and round-trips by provider id", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-vault-"));
  try {
    const vaultPath = path.join(dir, "credentials", "vault.json");
    const secret = `sk-test-${Date.now()}`;
    const put = putProviderSecret(vaultPath, "prov-a", { apiKey: secret });
    assert.equal(put.ok, true);
    const mode = statSync(vaultPath).mode & 0o777;
    assert.equal(mode, 0o600);
    const got = getProviderSecret(vaultPath, "prov-a");
    assert.equal(got.ok, true);
    assert.equal(got.ok && got.value?.apiKey, secret);
    const other = getProviderSecret(vaultPath, "missing");
    assert.equal(other.ok && other.value, null);
    assert.equal(deleteProviderSecret(vaultPath, "prov-a").ok, true);
    const after = getProviderSecret(vaultPath, "prov-a");
    assert.equal(after.ok && after.value, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("redactSecrets removes known keys from log lines", () => {
  const key = "sk-should-not-appear-in-logs";
  const line = `failed Authorization: Bearer ${key} for provider`;
  const redacted = redactSecrets(line, [key]);
  assert.equal(redacted.includes(key), false);
  assert.match(redacted, /\[REDACTED\]/);
  const vault = readVault(path.join(tmpdir(), "no-such-vault-file-exodus"));
  assert.equal(vault.ok, true);
});
