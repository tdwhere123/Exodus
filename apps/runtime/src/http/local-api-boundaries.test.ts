import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initProfile } from "../profile/init.js";
import { profilePaths } from "../profile/paths.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(root, "bootstrap.ts");

function spawnTs(args: string[]): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", entry, ...args], {
    env: { ...process.env, EXODUS_RUNTIME_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitReady(child: ChildProcess): Promise<{ url: string; out: string }> {
  let out = "";
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout\n${out}`)), 10_000);
    const onData = (c: string) => {
      out += c;
      const m = out.match(/exodus-runtime ready on (http:\/\/\S+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve({ url: m[1], out });
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`early exit ${code}\n${out}`));
    });
  });
}

test("local API: Host/Origin/token gates; secrets absent from process output and metadata", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-api-bound-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const child = spawnTs(["--profile", dir]);
    let captured = "";
    child.stdout!.on("data", (c: Buffer) => {
      captured += c.toString("utf8");
    });
    child.stderr!.on("data", (c: Buffer) => {
      captured += c.toString("utf8");
    });
    try {
      const { url } = await waitReady(child);
      const token = (JSON.parse(readFileSync(profilePaths(dir).localAuthToken, "utf8")) as { token: string })
        .token;
      const secret = `sk-boundary-${Date.now()}-DO-NOT-LOG`;

      // No bearer → 401 on settings
      const unauth = await fetch(`${url}/v1/settings/providers`);
      assert.equal(unauth.status, 401);

      // Bad Origin → 403
      const badOrigin = await fetch(`${url}/v1/settings/providers`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: "https://evil.example",
        },
      });
      assert.equal(badOrigin.status, 403);

      // Good auth upsert with secret
      const put = await fetch(`${url}/v1/settings/providers`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
          Origin: "http://127.0.0.1:5173",
        },
        body: JSON.stringify({
          id: "bound-prov",
          kind: "openai",
          displayName: "Bound",
          baseUrl: "http://127.0.0.1:9/v1",
          apiKey: secret,
          models: [{ id: "m", inputPricePerMTok: null, outputPricePerMTok: null }],
        }),
      });
      assert.equal(put.status, 200);
      const putBody = await put.text();
      assert.equal(putBody.includes(secret), false);

      const get = await fetch(`${url}/v1/settings/providers/bound-prov`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(get.status, 200);
      const getJson = (await get.json()) as {
        hasSecret: boolean;
        modelPrices: { inputPrice: string; outputPrice: string }[];
      };
      assert.equal(getJson.hasSecret, true);
      assert.equal(getJson.modelPrices[0]?.inputPrice, "未知");
      assert.equal(getJson.modelPrices[0]?.outputPrice, "未知");
      assert.equal(JSON.stringify(getJson).includes(secret), false);

      // integrations GET never returns key
      const integ = await fetch(`${url}/v1/integrations/bound-prov`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const integBody = await integ.text();
      assert.equal(integBody.includes(secret), false);
      assert.match(integBody, /"hasSecret":\s*true/);

      // Metadata file has no secret
      const metaPath = profilePaths(dir).providersConfig;
      assert.equal(readFileSync(metaPath, "utf8").includes(secret), false);

      // Process stdout/stderr must not contain the secret
      assert.equal(captured.includes(secret), false);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
    assert.equal(captured.includes(`sk-boundary-`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
