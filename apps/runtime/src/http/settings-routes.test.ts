import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import { handleSettingsRequest, type SettingsContext } from "./settings-routes.js";
import { ensureLocalAuth } from "../local-auth/token.js";
import { getProviderSecret } from "../creds/vault.js";

async function withServer(ctx: SettingsContext, fn: (base: string) => Promise<void>): Promise<void> {
  const server = createServer((req, res) => {
    void handleSettingsRequest(req, res, ctx).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end("no");
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(base);
  } finally {
    server.close();
    await once(server, "close");
  }
}

test("settings routes: multi-provider upsert, secret write-only, connect-test, no key in logs", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-settings-"));
  try {
    const providersConfig = path.join(dir, "providers.json");
    const credentialsVault = path.join(dir, "credentials", "vault.json");
    const localAuthToken = path.join(dir, "local-auth.json");
    assert.equal(ensureLocalAuth(localAuthToken).ok, true);

    const logs: string[] = [];
    const secretA = `sk-live-A-${Date.now()}`;
    const secretB = `sk-live-B-${Date.now()}`;
    const knownSecrets: string[] = [];

    const ctx: SettingsContext = {
      paths: { providersConfig, credentialsVault, localAuthToken },
      knownSecrets,
      log: (line) => logs.push(line),
      writable: true,
      transport: async () => ({ status: 200, bodyText: '{"ok":true}' }),
    };

    await withServer(ctx, async (base) => {
      const putA = await fetch(`${base}/v1/settings/providers`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "prov-a",
          kind: "openai",
          displayName: "A",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: secretA,
          models: [{ id: "m1", inputPricePerMTok: null }],
        }),
      });
      assert.equal(putA.status, 200);
      const bodyA = (await putA.json()) as {
        provider: { id: string };
        secretStored: boolean;
      };
      assert.equal(bodyA.provider.id, "prov-a");
      assert.equal(bodyA.secretStored, true);
      assert.equal(JSON.stringify(bodyA).includes(secretA), false);

      const putB = await fetch(`${base}/v1/settings/providers`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "prov-b",
          kind: "anthropic",
          displayName: "B",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: secretB,
          models: [{ id: "m2", outputPricePerMTok: null }],
        }),
      });
      assert.equal(putB.status, 200);

      const list = (await (await fetch(`${base}/v1/settings/providers`)).json()) as {
        providers: { id: string }[];
      };
      assert.deepEqual(list.providers.map((p) => p.id).sort(), ["prov-a", "prov-b"]);

      const getA = (await (await fetch(`${base}/v1/settings/providers/prov-a`)).json()) as {
        hasSecret: boolean;
        modelPrices: { inputPrice: string }[];
        provider: Record<string, unknown>;
      };
      assert.equal(getA.hasSecret, true);
      assert.equal(getA.modelPrices[0]?.inputPrice, "未知");
      assert.equal(JSON.stringify(getA).includes(secretA), false);
      assert.equal("apiKey" in getA.provider, false);

      // integrations: write-only
      const integ = await fetch(`${base}/v1/integrations/prov-a`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: secretA }),
      });
      assert.equal(integ.status, 200);
      const integGet = (await (await fetch(`${base}/v1/integrations/prov-a`)).json()) as {
        hasSecret: boolean;
      };
      assert.equal(integGet.hasSecret, true);
      assert.equal(JSON.stringify(integGet).includes(secretA), false);

      const connect = await fetch(`${base}/v1/settings/providers/prov-a/connect-test`, {
        method: "POST",
      });
      assert.equal(connect.status, 200);

      const vault = getProviderSecret(credentialsVault, "prov-a");
      assert.equal(vault.ok && vault.value?.apiKey, secretA);
      assert.equal(statSync(credentialsVault).mode & 0o777, 0o600);
    });

    const joined = logs.join("\n");
    assert.equal(joined.includes(secretA), false);
    assert.equal(joined.includes(secretB), false);
    // providers.json must not contain secrets
    const meta = readFileSync(providersConfig, "utf8");
    assert.equal(meta.includes(secretA), false);
    assert.equal(meta.includes(secretB), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
