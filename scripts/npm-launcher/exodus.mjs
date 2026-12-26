#!/usr/bin/env node
// Share the installer's runtime cache; pre-0.0.41 services re-enter here over IPC.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { version } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "../package.json"), "utf8"),
);

const DEFAULT_RELEASE_BASE_URL = "https://github.com/tdwhere123/Exodus/releases/download";
const RELEASE_MIRROR_HINT =
  "If the release is private or unreachable, set EXODUS_RELEASE_BASE_URL to a trusted mirror.";
const SUPPORTED = ["darwin-arm64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"];
// Well inside launchd's 20 s ExitTimeOut, which SIGKILLs only the launcher and orphans the runtime.
const TERMINATE_GRACE_MS = 5_000;

const PROTECTED_HOME_NAMES = [".t3", ".pi", ".codex", ".claude"];

function canonicalizePath(target) {
  const resolved = path.resolve(target);
  const missing = [];
  let current = resolved;
  while (true) {
    try {
      const real = fs.realpathSync(current);
      return missing.length === 0 ? real : path.join(real, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function normalizeForComparison(target) {
  const resolved = path.resolve(target);
  return process.platform === "darwin" || process.platform === "win32"
    ? resolved.toLowerCase()
    : resolved;
}

function isSameOrWithin(candidate, root) {
  const rel = path.relative(normalizeForComparison(root), normalizeForComparison(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertSafeExodusHome(home) {
  const userHome = os.homedir();
  const candidates = [path.resolve(home), canonicalizePath(home)];
  for (const name of PROTECTED_HOME_NAMES) {
    const lexicalRoot = path.join(userHome, name);
    const roots = [lexicalRoot, canonicalizePath(lexicalRoot)];
    for (const candidate of candidates) {
      for (const root of roots) {
        if (isSameOrWithin(candidate, root)) {
          throw new Error(
            `Refusing to use protected EXODUS_HOME directory: ${home} (protected: ${PROTECTED_HOME_NAMES.map((n) => `~/${n}`).join(", ")}).`,
          );
        }
      }
    }
  }
}

function exodusHome() {
  const raw = (process.env.EXODUS_HOME || "").trim();
  let home;
  if (raw === "") home = path.join(os.homedir(), ".exodus-release");
  else if (raw === "~") home = os.homedir();
  else if (raw.startsWith("~/") || raw.startsWith("~\\"))
    home = path.join(os.homedir(), raw.slice(2));
  else home = path.resolve(raw);
  assertSafeExodusHome(home);
  return home;
}

const isTransient = (status) => status === 408 || status === 429 || status >= 500;

function releaseAssetUrl(base, name) {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${encodeURIComponent(`v${version}`)}/${encodeURIComponent(name)}`;
  url.hash = "";
  return url;
}

async function get(url, usesDefaultRelease) {
  const assetLabel = `${url.origin}${url.pathname}`;
  const mirrorHint = usesDefaultRelease ? ` ${RELEASE_MIRROR_HINT}` : "";
  let response;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await fetch(url);
      if (attempt === 4 || !isTransient(response.status)) break;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === 4) {
        throw new Error(`Could not reach ${assetLabel}.${mirrorHint}`, { cause: error });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)));
  }
  if (response.status === 404) {
    throw new Error(
      `${assetLabel} is not available. If Exodus ${version} was just released, try again in a few minutes.${mirrorHint}`,
    );
  }
  if (!response.ok) {
    throw new Error(`GET ${assetLabel} returned HTTP ${response.status}.${mirrorHint}`);
  }
  return response;
}

async function download(url, file, usesDefaultRelease) {
  const response = await get(url, usesDefaultRelease);
  const total = Number(response.headers.get("content-length")) || 0;
  const hash = crypto.createHash("sha256");
  const out = fs.openSync(file, "w");
  const tty = process.stderr.isTTY;
  let received = 0;
  let shown = -1;
  try {
    for await (const chunk of response.body) {
      hash.update(chunk);
      fs.writeSync(out, chunk);
      received += chunk.byteLength;
      // Redraw once per percent (or per MB without a length), not per chunk.
      const step = total ? Math.floor((received * 100) / total) : Math.floor(received / 1048576);
      if (tty && step !== shown) {
        shown = step;
        const percent = total ? ` ${step}%` : "";
        process.stderr.write(
          `\r\x1b[2Kexodus: downloading Exodus ${version}${percent} (${(received / 1048576).toFixed(1)} MB)`,
        );
      }
    }
  } finally {
    fs.closeSync(out);
    if (tty) process.stderr.write("\r\x1b[2K");
  }
  return hash.digest("hex");
}

async function install(dir, key, base, repository) {
  // The producer and each standalone installer use the same archive and executable names.
  const archive = `exodus-${version}-${key}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
  const usesDefaultRelease = base === DEFAULT_RELEASE_BASE_URL;
  if (/[\r\n]/.test(base + repository))
    throw new Error("release source values must be single-line");
  const sums = await (await get(releaseAssetUrl(base, "SHA256SUMS"), usesDefaultRelease)).text();
  const expected = /^([0-9a-f]{64})\s+\*?(.+)$/im;
  const line = sums
    .split(/\r?\n/)
    .map((l) => expected.exec(l.trim()))
    .find((m) => m && m[2] === archive);
  if (!line) throw new Error(`${archive} is not listed in the release's SHA256SUMS`);

  // Stage beside the destination and rename atomically to avoid half-installed versions.
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const staging = fs.mkdtempSync(`${dir}.staging-`);
  try {
    const file = path.join(staging, archive);
    if (
      (await download(releaseAssetUrl(base, archive), file, usesDefaultRelease)) !==
      line[1].toLowerCase()
    ) {
      throw new Error(`checksum mismatch for ${archive}`);
    }
    // Windows' own tar.exe reads zip; a Git-for-Windows tar on PATH cannot.
    const tar =
      process.platform === "win32" ? `${process.env.SystemRoot}\\System32\\tar.exe` : "tar";
    const extract = spawnSync(tar, ["-xf", file, "-C", staging, "--strip-components=1"], {
      stdio: "inherit",
    });
    if (extract.status !== 0) throw new Error(`could not extract ${archive}`);
    fs.rmSync(file);
    const validate = spawnSync(
      path.join(staging, process.platform === "win32" ? "exodus.exe" : "exodus"),
      ["--version"],
      {
        stdio: ["ignore", "ignore", "pipe"],
        encoding: "utf8",
        timeout: 30_000,
        killSignal: "SIGKILL",
      },
    );
    if (validate.status !== 0) {
      throw executableError(
        key,
        validate.error?.message ||
          validate.stderr?.trim() ||
          `--version exited with ${validate.signal || validate.status}`,
      );
    }
    fs.writeFileSync(path.join(staging, ".install-complete"), `${version}\n`);
    publish(staging, dir);
    const source = path.join(path.dirname(path.dirname(dir)), "release-source");
    const temporary = `${source}.${process.pid}.tmp`;
    fs.writeFileSync(
      temporary,
      `${version.includes("-preview.") ? "preview" : "stable"}\n${base}\n${repository}\n`,
      { mode: 0o600 },
    );
    fs.renameSync(temporary, source);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

const isComplete = (dir) => {
  try {
    return fs.readFileSync(path.join(dir, ".install-complete"), "utf8").trim() === version;
  } catch {
    return false;
  }
};

/** Preserve concurrently published complete installs; replace only incomplete folders without the completion marker. */
function publish(staging, dir) {
  try {
    fs.renameSync(staging, dir);
    return;
  } catch (error) {
    if (isComplete(dir)) return;
    if (!fs.existsSync(dir)) throw error;
  }
  const lock = `${dir}.lock`;
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error(
      `another Exodus launcher is installing ${version}. If none is running, delete ${lock} and try again.`,
      { cause: error },
    );
  }
  const stale = `${staging}.stale`;
  try {
    // A peer may have published between our marker check and taking the lock.
    if (isComplete(dir)) return;
    // Move it aside rather than deleting in place: once the folder is empty, a
    // peer's first rename can land in it.
    fs.renameSync(dir, stale);
    try {
      fs.renameSync(staging, dir);
    } catch (error) {
      if (!isComplete(dir)) throw error;
    }
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
    fs.rmSync(stale, { recursive: true, force: true });
  }
}

async function main() {
  const key = `${process.platform}-${process.arch}`;
  if (!SUPPORTED.includes(key)) {
    throw new Error(
      `no Exodus CLI build is available for ${key} (supported: ${SUPPORTED.join(", ")}).`,
    );
  }
  const home = exodusHome();
  const sourceFile = path.join(home, "cli-runtime", "release-source");
  const override = process.env.EXODUS_RELEASE_BASE_URL?.trim();
  let saved = [];
  if (!override) {
    try {
      saved = fs.readFileSync(sourceFile, "utf8").split(/\r?\n/);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (
    saved.length &&
    (!["stable", "preview"].includes(saved[0]) ||
      !["https:", "http:"].includes(URL.parse(saved[1] ?? "")?.protocol))
  ) {
    throw new Error(
      "The saved Exodus release source is invalid. Set EXODUS_RELEASE_BASE_URL to your trusted source or reinstall.",
    );
  }
  const base = override || saved[1] || DEFAULT_RELEASE_BASE_URL;
  const repository =
    process.env.EXODUS_RELEASE_REPOSITORY?.trim() ||
    saved[2] ||
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/?$/.exec(base)?.[1] ||
    "";
  const dir = path.join(home, "cli-runtime", "versions", version);
  if (!isComplete(dir)) await install(dir, key, base, repository);

  // Service IPC and signals must reach the child; terminal Ctrl-C already does, so do not forward SIGINT twice.
  const ipc = process.send !== undefined;
  const child = spawn(
    path.join(dir, process.platform === "win32" ? "exodus.exe" : "exodus"),
    process.argv.slice(2),
    {
      stdio: ipc ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
      // The executable lives in the Exodus home, so this is how it knows npm launched it.
      env: {
        ...process.env,
        EXODUS_RELEASE_BASE_URL: base,
        EXODUS_RELEASE_REPOSITORY: repository || undefined,
        EXODUS_NPM_LAUNCHER_PATH: import.meta.filename,
      },
    },
  );
  if (ipc) {
    process.on("message", (message) => child.connected && child.send(message));
    child.on("message", (message) => process.connected && process.send(message));
    process.on("disconnect", () => child.connected && child.disconnect());
  }
  let force;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      if (!ipc && signal === "SIGINT") return;
      child.kill(signal);
      force ??= setTimeout(() => killTree(child), TERMINATE_GRACE_MS).unref();
    });
  }
  child.on("error", (error) => fail(executableError(key, error.message)));
  child.on("exit", (code, signal) =>
    process.exit(code ?? 128 + (os.constants.signals[signal] || 1)),
  );
}

/** SIGKILL the runtime and its providers, which a runtime stuck on shutdown never stops. */
function killTree(child) {
  const pids = [child.pid];
  if (process.platform !== "win32") {
    const table =
      spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 2_000 }).stdout ||
      "";
    const rows = table
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number));
    for (let i = 0; i < pids.length; i++) {
      for (const [pid, ppid] of rows) if (ppid === pids[i]) pids.push(pid);
    }
  }
  for (const pid of pids.slice(1)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  child.kill("SIGKILL");
}

function executableError(key, detail) {
  return new Error(
    `could not run Exodus ${version} for ${key}: ${detail}` +
      (process.platform === "linux"
        ? "\nThe Linux release requires glibc; musl-based systems such as Alpine are not supported. Use a glibc-based Linux environment."
        : ""),
  );
}

function fail(error) {
  process.stderr.write(`exodus: ${error.message}\n`);
  process.exit(1);
}

await main().catch(fail);
