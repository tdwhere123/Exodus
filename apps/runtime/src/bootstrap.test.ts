import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(root, "bootstrap.ts");

test("bootstrap prints ready and serves /health", async () => {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", entry],
    {
      env: { ...process.env, EXODUS_RUNTIME_PORT: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  try {
    let stdout = "";
    child.stdout.setEncoding("utf8");
    const ready = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("bootstrap timeout")), 10_000);
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        const m = stdout.match(/exodus-runtime ready on (http:\/\/\S+)/);
        if (m?.[1]) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`bootstrap exited early: ${code}\n${stdout}`));
      });
    });

    const res = await fetch(`${ready}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean };
    assert.equal(body.ok, true);
  } finally {
    child.kill("SIGTERM");
    await once(child, "exit").catch(() => undefined);
  }
});
