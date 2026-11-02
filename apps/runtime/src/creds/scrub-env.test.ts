import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { MODEL_CREDENTIAL_ENV_KEYS, scrubEnvForChild } from "./scrub-env.js";

test("scrubEnvForChild removes known model credential keys", () => {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    HOME: "/tmp",
    OPENAI_API_KEY: "sk-leak-openai",
    ANTHROPIC_API_KEY: "sk-leak-anthropic",
    EXODUS_MODEL_API_KEY: "sk-leak-exodus",
    CUSTOM_API_KEY: "sk-leak-custom",
    SAFE_FLAG: "1",
  };
  const scrubbed = scrubEnvForChild(env);
  assert.equal(scrubbed.PATH, "/usr/bin");
  assert.equal(scrubbed.SAFE_FLAG, "1");
  assert.equal(scrubbed.OPENAI_API_KEY, undefined);
  assert.equal(scrubbed.ANTHROPIC_API_KEY, undefined);
  assert.equal(scrubbed.EXODUS_MODEL_API_KEY, undefined);
  assert.equal(scrubbed.CUSTOM_API_KEY, undefined);
  assert.ok(MODEL_CREDENTIAL_ENV_KEYS.includes("OPENAI_API_KEY"));
});

test("real child process: unscrubbed env leaks; scrubbed env does not", async () => {
  const secret = `sk-obs-${Date.now()}-secret`;
  const probe = `
    const keys = Object.keys(process.env).filter((k) => /API_KEY|SECRET_KEY|ACCESS_TOKEN/i.test(k));
    const vals = keys.map((k) => process.env[k]).join("|");
    process.stdout.write(vals);
  `;

  // Negative control: secret present in child env.
  const leak = spawn(process.execPath, ["-e", probe], {
    env: { ...process.env, OPENAI_API_KEY: secret, PATH: process.env.PATH },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let leakOut = "";
  leak.stdout!.setEncoding("utf8");
  leak.stdout!.on("data", (c: string) => {
    leakOut += c;
  });
  await once(leak, "exit");
  assert.match(leakOut, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  // Scrubbed: secret must not appear.
  const scrubbed = scrubEnvForChild({
    ...process.env,
    OPENAI_API_KEY: secret,
    ANTHROPIC_API_KEY: secret,
  });
  assert.equal(scrubbed.OPENAI_API_KEY, undefined);
  const clean = spawn(process.execPath, ["-e", probe], {
    env: scrubbed,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let cleanOut = "";
  clean.stdout!.setEncoding("utf8");
  clean.stdout!.on("data", (c: string) => {
    cleanOut += c;
  });
  await once(clean, "exit");
  assert.doesNotMatch(cleanOut, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
