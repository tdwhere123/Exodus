// @effect-diagnostics nodeBuiltinImport:off - tests spawn the standalone Node npm launcher CLI directly.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

const LAUNCHER = path.resolve(import.meta.dirname, "exodus.mjs");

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
