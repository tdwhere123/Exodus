// @effect-diagnostics nodeBuiltinImport:off - tests spawn the standalone Node npm launcher CLI directly.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

const LAUNCHER = path.resolve(import.meta.dirname, "exodus.mjs");

describe.skipIf(process.platform !== "linux")("npm release channel", () => {
  it("installs from a local mirror and preserves the source for the CLI", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-npm-install-"));
    const server = http.createServer();
    try {
      const version = "1.2.3";
      const key = `linux-${process.arch}`;
      const stem = `exodus-${version}-${key}`;
      const archiveName = `${stem}.tar.gz`;
      fs.mkdirSync(path.join(root, "npm"));
      fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
      fs.copyFileSync(LAUNCHER, path.join(root, "npm", "exodus.mjs"));
      fs.mkdirSync(path.join(root, stem));
      fs.writeFileSync(
        path.join(root, stem, "exodus"),
        '#!/bin/sh\nprintf "%s\\n" "$EXODUS_RELEASE_BASE_URL"\n',
        { mode: 0o755 },
      );
      const tar = spawnSync("tar", ["-czf", path.join(root, archiveName), "-C", root, stem]);
      expect(tar.status).toBe(0);
      const archive = fs.readFileSync(path.join(root, archiveName));
      const digest = crypto.createHash("sha256").update(archive).digest("hex");
      server.on("request", (request, response) => {
        if (request.url === `/v${version}/SHA256SUMS`) response.end(`${digest}  ${archiveName}\n`);
        else if (request.url === `/v${version}/${archiveName}`) response.end(archive);
        else {
          response.statusCode = 404;
          response.end();
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing local fixture port");
      const base = `http://127.0.0.1:${address.port}`;
      const home = path.join(root, "home");
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = spawn(
            process.execPath,
            [path.join(root, "npm", "exodus.mjs"), "--version"],
            {
              env: {
                ...process.env,
                HOME: root,
                USERPROFILE: root,
                EXODUS_HOME: home,
                EXODUS_RELEASE_BASE_URL: base,
                EXODUS_RELEASE_REPOSITORY: "local/releases",
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let stdout = "",
            stderr = "";
          child.stdout.on("data", (data) => {
            stdout += data;
          });
          child.stderr.on("data", (data) => {
            stderr += data;
          });
          child.on("error", reject);
          child.on("close", (code) => resolve({ code, stdout, stderr }));
        },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe(base);
      expect(fs.readFileSync(path.join(home, "cli-runtime", "release-source"), "utf8")).toBe(
        `stable\n${base}\nlocal/releases\n`,
      );
      const cached = spawnSync(
        process.execPath,
        [path.join(root, "npm", "exodus.mjs"), "--version"],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            HOME: root,
            USERPROFILE: root,
            EXODUS_HOME: home,
            EXODUS_RELEASE_BASE_URL: undefined,
            EXODUS_RELEASE_REPOSITORY: undefined,
          },
        },
      );
      expect(cached.status, cached.stderr).toBe(0);
      expect(cached.stdout.trim()).toBe(base);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([undefined, "http://127.0.0.1:9/mirror"])(
    "passes the selected source to a cached npm runtime (%s)",
    (base) => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-npm-cached-"));
      try {
        fs.mkdirSync(path.join(root, "npm"));
        fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "1.2.3" }));
        fs.copyFileSync(LAUNCHER, path.join(root, "npm", "exodus.mjs"));
        const runtime = path.join(root, "home", "cli-runtime", "versions", "1.2.3");
        fs.mkdirSync(runtime, { recursive: true });
        fs.writeFileSync(path.join(runtime, ".install-complete"), "1.2.3\n");
        fs.writeFileSync(
          path.join(runtime, "exodus"),
          '#!/bin/sh\nprintf "%s\\n" "$EXODUS_RELEASE_BASE_URL"\n',
          { mode: 0o755 },
        );
        const result = spawnSync(
          process.execPath,
          [path.join(root, "npm", "exodus.mjs"), "--version"],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              HOME: root,
              USERPROFILE: root,
              EXODUS_HOME: path.join(root, "home"),
              EXODUS_RELEASE_BASE_URL: base,
            },
          },
        );
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe(
          base ?? "https://github.com/tdwhere123/Exodus/releases/download",
        );
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  );
});

function makeSandboxHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-npm-launcher-test-"));
  for (const name of [".t3", ".pi", ".codex", ".claude"]) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
  }
  return dir;
}

describe("npm-launcher EXODUS_HOME protected directory guard", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([".t3", ".pi", ".codex", ".claude"])(
    "rejects EXODUS_HOME=~/%s without writing to it",
    (name) => {
      const fakeHome = makeSandboxHome();
      tempDirs.push(fakeHome);

      const res = spawnSync(process.execPath, [LAUNCHER, "--version"], {
        env: {
          ...process.env,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          EXODUS_HOME: `~/${name}`,
          EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1/unreachable",
        },
        encoding: "utf8",
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("Refusing to use protected EXODUS_HOME directory");
      expect(fs.existsSync(path.join(fakeHome, name, "cli-runtime"))).toBe(false);
    },
  );

  it("rejects subdirectories and symlinks pointing into ~/.t3", () => {
    const fakeHome = makeSandboxHome();
    tempDirs.push(fakeHome);
    const linkPath = path.join(fakeHome, "linked-home");
    fs.symlinkSync(path.join(fakeHome, ".t3"), linkPath);

    for (const candidate of [
      path.join(fakeHome, ".t3", "nested"),
      linkPath,
      path.join(linkPath, "sub"),
    ]) {
      const res = spawnSync(process.execPath, [LAUNCHER, "--version"], {
        env: {
          ...process.env,
          HOME: fakeHome,
          USERPROFILE: fakeHome,
          EXODUS_HOME: candidate,
          EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1/unreachable",
        },
        encoding: "utf8",
      });

      expect(res.status).not.toBe(0);
      expect(res.stderr).toContain("Refusing to use protected EXODUS_HOME directory");
    }
    expect(fs.existsSync(path.join(fakeHome, ".t3", "cli-runtime"))).toBe(false);
  });

  it("does not falsely reject sibling directories like ~/.t3-custom", () => {
    const fakeHome = makeSandboxHome();
    tempDirs.push(fakeHome);
    const sibling = path.join(fakeHome, ".t3-custom");

    const res = spawnSync(process.execPath, [LAUNCHER, "--version"], {
      env: {
        ...process.env,
        HOME: fakeHome,
        USERPROFILE: fakeHome,
        EXODUS_HOME: sibling,
        // Fails at network download rather than the protected-home guard.
        EXODUS_RELEASE_BASE_URL: "http://127.0.0.1:1/unreachable",
      },
      encoding: "utf8",
    });

    expect(res.stderr).not.toContain("Refusing to use protected EXODUS_HOME directory");
  });
});
