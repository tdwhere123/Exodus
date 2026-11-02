import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { initProfile } from "./profile/init.js";
import { profilePaths } from "./profile/paths.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const entry = path.join(root, "bootstrap.ts");
const cliEntry = path.join(root, "cli.ts");

function spawnTs(script: string, args: string[], env: NodeJS.ProcessEnv = {}): ChildProcess {
  return spawn(process.execPath, ["--import", "tsx", script, ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitReady(child: ChildProcess, timeoutMs = 10_000): Promise<string> {
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  return await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`bootstrap timeout\n${stdout}`)), timeoutMs);
    const onData = (chunk: string) => {
      stdout += chunk;
      const m = stdout.match(/exodus-runtime ready on (http:\/\/\S+)/);
      if (m?.[1]) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stdout!.on("data", onData);
    child.stderr!.on("data", (c: string) => {
      stdout += c;
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`bootstrap exited early: ${code}\n${stdout}`));
    });
  });
}

async function waitExit(child: ChildProcess, timeoutMs = 10_000): Promise<{ code: number | null; out: string }> {
  let out = "";
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  child.stdout!.on("data", (c: string) => {
    out += c;
  });
  child.stderr!.on("data", (c: string) => {
    out += c;
  });
  const result = await Promise.race([
    once(child, "exit").then((args) => ({ code: args[0] as number | null, out })),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`exit timeout\n${out}`)), timeoutMs),
    ),
  ]);
  return result;
}

function readAuthToken(profileDir: string): string {
  const authPath = profilePaths(profileDir).localAuthToken;
  const doc = JSON.parse(readFileSync(authPath, "utf8")) as { token: string };
  assert.ok(typeof doc.token === "string" && doc.token.length >= 32);
  return doc.token;
}

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...extra };
}

test("bootstrap prints ready and serves /health when profile is valid", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-rt-"));
  try {
    const init = initProfile(dir);
    assert.equal(init.ok, true);
    const child = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
    try {
      const ready = await waitReady(child);
      const res = await fetch(`${ready}/health`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; writable: boolean; stopped: boolean; profileDir?: string };
      assert.equal(body.ok, true);
      assert.equal(body.writable, true);
      assert.equal(body.stopped, false);
      // Unauthenticated health is minimal — no profileDir leak required.
      assert.equal(body.profileDir, undefined);
      // Auth channel file exists for Desktop main.
      assert.equal(existsSync(profilePaths(dir).localAuthToken), true);
    } finally {
      child.kill("SIGTERM");
      await once(child, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("second process cannot acquire write lock while first holds it", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-rt-lock-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const first = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
    try {
      const ready = await waitReady(first);
      const token = readAuthToken(dir);
      const health = await fetch(`${ready}/health`);
      assert.equal(health.status, 200);
      const write = await fetch(`${ready}/write-probe`, {
        method: "POST",
        headers: authHeaders(token),
      });
      assert.equal(write.status, 200);

      const second = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
      const exited = await waitExit(second);
      assert.notEqual(exited.code, 0);
      assert.match(exited.out, /RESOURCE_LIMIT/);
      assert.doesNotMatch(exited.out, /exodus-runtime ready/);
    } finally {
      first.kill("SIGTERM");
      await once(first, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("global stop persists across restart and blocks writable paths", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-rt-stop-"));
  try {
    assert.equal(initProfile(dir).ok, true);

    const stopper = spawnTs(cliEntry, ["stop", "--profile", dir, "--reason", "test-stop"]);
    const stopExit = await waitExit(stopper);
    assert.equal(stopExit.code, 0);
    assert.match(stopExit.out, /global stop written/);

    const first = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
    try {
      const ready = await waitReady(first);
      const token = readAuthToken(dir);
      const body = (await (await fetch(`${ready}/health`)).json()) as {
        writable: boolean;
        stopped: boolean;
      };
      assert.equal(body.stopped, true);
      assert.equal(body.writable, false);
      const write = await fetch(`${ready}/write-probe`, {
        method: "POST",
        headers: authHeaders(token),
      });
      assert.equal(write.status, 503);
    } finally {
      first.kill("SIGTERM");
      await once(first, "exit").catch(() => undefined);
    }

    // Kill-and-restart: stop flag must still apply before writable open.
    const second = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
    try {
      const ready2 = await waitReady(second);
      const body2 = (await (await fetch(`${ready2}/health`)).json()) as {
        writable: boolean;
        stopped: boolean;
      };
      assert.equal(body2.stopped, true);
      assert.equal(body2.writable, false);
    } finally {
      second.kill("SIGTERM");
      await once(second, "exit").catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("damaged data-version fails start and does not recreate a healthy marker", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-rt-corrupt-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const paths = profilePaths(dir);
    writeFileSync(paths.dataVersion, "{not-json", "utf8");
    const before = readFileSync(paths.dataVersion, "utf8");

    const child = spawnTs(entry, ["--profile", dir], { EXODUS_RUNTIME_PORT: "0" });
    const exited = await waitExit(child);
    assert.notEqual(exited.code, 0);
    assert.match(exited.out, /STORAGE_UNAVAILABLE/);
    assert.doesNotMatch(exited.out, /exodus-runtime ready/);

    const after = readFileSync(paths.dataVersion, "utf8");
    assert.equal(after, before);
    assert.equal(after.includes("exodus-profile"), false);

    // Missing profile dir: must not mkdir a fresh empty profile.
    const missing = path.join(dir, "does-not-exist-profile");
    const missingChild = spawnTs(entry, ["--profile", missing], { EXODUS_RUNTIME_PORT: "0" });
    const missingExit = await waitExit(missingChild);
    assert.notEqual(missingExit.code, 0);
    assert.match(missingExit.out, /STORAGE_UNAVAILABLE/);
    assert.equal(existsSync(path.join(missing, "data-version.json")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("doctor reports real per-item status including damage", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "exodus-rt-doctor-"));
  try {
    assert.equal(initProfile(dir).ok, true);
    const okDoc = spawnTs(cliEntry, ["doctor", "--profile", dir]);
    const okExit = await waitExit(okDoc);
    assert.equal(okExit.code, 0);
    assert.match(okExit.out, /ok {2}node-version/);
    assert.match(okExit.out, /ok {2}profile-path/);
    assert.match(okExit.out, /ok {2}data-version/);
    assert.match(okExit.out, /ok {2}write-lock/);
    assert.match(okExit.out, /ok {2}global-stop/);
    assert.match(okExit.out, /doctor: PASS/);

    writeFileSync(profilePaths(dir).dataVersion, '{"kind":"nope","version":1}\n', "utf8");
    const badDoc = spawnTs(cliEntry, ["doctor", "--profile", dir]);
    const badExit = await waitExit(badDoc);
    assert.notEqual(badExit.code, 0);
    assert.match(badExit.out, /FAIL {2}data-version/);
    assert.match(badExit.out, /doctor: FAIL/);
    assert.doesNotMatch(badExit.out, /doctor: PASS/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
