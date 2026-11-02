import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  deleteProvider,
  listProviders,
  toPublicProvider,
  upsertProvider,
} from "./provider-store.js";

test("provider store CRUD keeps multiple providers without secrets on disk metadata", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-prov-"));
  try {
    const cfg = path.join(dir, "providers.json");
    const a = upsertProvider(cfg, {
      id: "openai-a",
      kind: "openai",
      displayName: "OpenAI A",
      baseUrl: "https://api.openai.com/v1",
      models: [{ id: "gpt-x", inputPricePerMTok: null, outputPricePerMTok: null }],
    });
    assert.equal(a.ok, true);
    const b = upsertProvider(cfg, {
      id: "anthropic-b",
      kind: "anthropic",
      displayName: "Anthropic B",
      baseUrl: "https://api.anthropic.com",
      models: [{ id: "claude-x", inputPricePerMTok: 3 }],
    });
    assert.equal(b.ok, true);
    const listed = listProviders(cfg);
    assert.equal(listed.ok, true);
    assert.equal(listed.ok && listed.value.length, 2);
    const raw = readFileSync(cfg, "utf8");
    assert.equal(raw.toLowerCase().includes("apikey"), false);
    assert.equal(raw.includes("sk-"), false);
    if (a.ok) {
      const pub = toPublicProvider(a.value);
      assert.equal("apiKey" in pub, false);
    }
    assert.equal(deleteProvider(cfg, "openai-a").ok, true);
    const after = listProviders(cfg);
    assert.equal(after.ok && after.value.map((p) => p.id).join(","), "anthropic-b");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
