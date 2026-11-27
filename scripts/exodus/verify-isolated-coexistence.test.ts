// @effect-diagnostics nodeBuiltinImport:off - Exercises the real shell entrypoint in dry-run mode and synthetic fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveLauncherConfig } from "./launcherConfig.ts";
import { diffDecoy, inspectProtectedTrace, snapshotDecoy } from "./verify-isolated-coexistence.ts";

const launcher = NodePath.join(import.meta.dirname, "start-exodus-wsl2.sh");
const fixtures: string[] = [];

function makeHome(): string {
  const home = NodeFS.mkdtempSync("/tmp/exodus-launcher-test-");
  fixtures.push(home);
  return home;
}

function inspectLauncher(home: string, args: readonly string[]) {
  return JSON.parse(
    NodeChildProcess.execFileSync(launcher, args, {
      cwd: home,
      env: { HOME: home, PATH: `${NodePath.dirname(NodeProcess.execPath)}:/usr/bin:/bin` },
      encoding: "utf8",
    }),
  ) as unknown;
}

afterEach(() => {
  for (const path of fixtures.splice(0)) NodeFS.rmSync(path, { force: true, recursive: true });
});

describe("standalone launcher", () => {
  it("prints the live command and isolated default paths without creating state", () => {
    const home = makeHome();
    const config = resolveLauncherConfig({
      env: { HOME: home },
      cwd: home,
      node: NodeProcess.execPath,
    });
    const stateDir = NodePath.join(home, ".exodus", "userdata");
    expect(inspectLauncher(home, ["--dry-run"])).toEqual({
      command: [
        NodeProcess.execPath,
        NodePath.resolve(import.meta.dirname, "../../apps/server/dist/bin.mjs"),
        "serve",
        "--mode",
        "web",
        "--no-browser",
      ],
      environment: config.environment,
      unsetEnvironment: [
        "VITE_DEV_SERVER_URL",
        "EXODUS_BOOTSTRAP_FD",
        "EXODUS_MODE",
        "EXODUS_NO_BROWSER",
      ],
      paths: {
        stateDir,
        database: NodePath.join(stateDir, "statev2.sqlite"),
        runtime: NodePath.join(stateDir, "server-runtime.json"),
        ownershipLock: NodePath.join(stateDir, "server-owner.sqlite"),
      },
    });
    expect(inspectLauncher(home, ["--print-env"])).toEqual({
      EXODUS_HOME: NodePath.join(home, ".exodus"),
      EXODUS_PORT: "3783",
      EXODUS_HOST: "127.0.0.1",
      EXODUS_PI_AGENT_DIR: NodePath.join(home, ".exodus", "pi", "agent"),
      PI_CODING_AGENT_DIR: NodePath.join(home, ".exodus", "pi", "agent"),
      PI_CODING_AGENT_SESSION_DIR: NodePath.join(home, ".exodus", "pi", "agent", "sessions"),
    });
    expect(NodeFS.readdirSync(home)).toEqual([]);
  });

  it("resolves relative and home-relative overrides and prefers the Exodus Pi override", () => {
    const home = makeHome();
    const base = {
      env: { HOME: home, EXODUS_HOME: "relative", EXODUS_HOST: "::1", EXODUS_PORT: "43783" },
      cwd: home,
      node: NodeProcess.execPath,
      canonicalize: (path: string) => path,
    };
    const pi = resolveLauncherConfig({
      ...base,
      env: { ...base.env, PI_CODING_AGENT_DIR: "~/.pi/agent" },
    });
    expect(pi.environment.PI_CODING_AGENT_DIR).toBe(NodePath.join(home, ".pi", "agent"));
    const exodus = resolveLauncherConfig({
      ...base,
      env: { ...pi.environment, HOME: home, EXODUS_PI_AGENT_DIR: "~/different-agent" },
    });
    expect(exodus.environment).toMatchObject({
      EXODUS_HOME: NodePath.join(home, "relative"),
      EXODUS_PORT: "43783",
      EXODUS_HOST: "::1",
      EXODUS_PI_AGENT_DIR: NodePath.join(home, "different-agent"),
      PI_CODING_AGENT_DIR: NodePath.join(home, "different-agent"),
      PI_CODING_AGENT_SESSION_DIR: NodePath.join(home, "different-agent", "sessions"),
    });
  });

  it("refuses decoy state through direct paths or symlinks, including a symlinked userdata", () => {
    const home = makeHome();
    const decoy = NodePath.join(home, ".t3");
    const alias = NodePath.join(home, "state-alias");
    const exodusHome = NodePath.join(home, ".exodus");
    NodeFS.mkdirSync(decoy);
    NodeFS.mkdirSync(exodusHome);
    NodeFS.symlinkSync(decoy, alias);
    NodeFS.symlinkSync(decoy, NodePath.join(exodusHome, "userdata"));
    const resolve = (path: string) =>
      resolveLauncherConfig({
        env: { HOME: home, EXODUS_HOME: path },
        cwd: home,
        node: NodeProcess.execPath,
      });
    expect(() => resolve("~/.t3")).toThrow(/protected home directory/);
    expect(() => resolve("other/../.t3/fresh")).toThrow(/protected home directory/);
    expect(() => resolve(NodePath.join(alias, "fresh"))).toThrow(/protected home directory/);
    expect(() => resolve(exodusHome)).toThrow(/EXODUS_HOME\/userdata/);
    expect(resolve("~/.t3-exodus").environment.EXODUS_HOME).toBe(NodePath.join(home, ".t3-exodus"));
  });

  it("rejects a default Pi path redirected to the decoy Pi home", () => {
    const home = makeHome();
    const exodusHome = NodePath.join(home, ".exodus");
    const decoyPi = NodePath.join(home, ".pi");
    NodeFS.mkdirSync(exodusHome);
    NodeFS.mkdirSync(decoyPi);
    NodeFS.symlinkSync(decoyPi, NodePath.join(exodusHome, "pi"));
    expect(() =>
      resolveLauncherConfig({ env: { HOME: home }, cwd: home, node: NodeProcess.execPath }),
    ).toThrow(/Default Pi directories must resolve inside EXODUS_HOME/);
  });

  it("requires explicit opt-in for the reserved port after decimal normalization", () => {
    const home = makeHome();
    const config = (port: string, allowNonstandardPort = false) =>
      resolveLauncherConfig({
        env: { HOME: home, EXODUS_PORT: port },
        cwd: home,
        node: NodeProcess.execPath,
        allowNonstandardPort,
      });
    expect(() => config("3773")).toThrow(/requires --allow-nonstandard-port/);
    expect(() => config("03773")).toThrow(/requires --allow-nonstandard-port/);
    expect(config("03773", true).environment.EXODUS_PORT).toBe("3773");
    expect(() => config("0")).toThrow(/1 to 65535/);
    expect(() => config("1e4")).toThrow(/decimal port/);
  });

  it("reports a launcher refusal on stderr and exits with status one", () => {
    const home = makeHome();
    const result = NodeChildProcess.spawnSync(launcher, ["--dry-run"], {
      cwd: home,
      env: {
        HOME: home,
        PATH: `${NodePath.dirname(NodeProcess.execPath)}:/usr/bin:/bin`,
        EXODUS_PORT: "3773",
      },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      "Exodus launcher: EXODUS_PORT=3773 requires --allow-nonstandard-port.\n",
    );
  });
});

describe("coexistence evidence", () => {
  it("detects canary changes and new or missing decoy files", () => {
    const home = makeHome();
    const decoy = NodePath.join(home, ".t3");
    const canary = NodePath.join(decoy, "canary");
    const state = NodePath.join(decoy, "runtime.json");
    NodeFS.mkdirSync(decoy);
    NodeFS.writeFileSync(canary, "original");
    NodeFS.writeFileSync(state, "sentinel");
    const before = snapshotDecoy(decoy);
    expect(diffDecoy(before, snapshotDecoy(decoy))).toEqual([]);
    NodeFS.writeFileSync(canary, "modified");
    NodeFS.rmSync(state);
    NodeFS.writeFileSync(NodePath.join(decoy, "unexpected"), "unexpected");
    expect(diffDecoy(before, snapshotDecoy(decoy))).toEqual([
      ".",
      "canary",
      "runtime.json",
      "unexpected",
    ]);
  });

  it("allows decoy root metadata probes and reports attempts to open or enumerate protected data", () => {
    const home = "/tmp/exodus-audit";
    const metadata = `51 newfstatat(AT_FDCWD, "${home}/.t3", {}, 0) = 0`;
    const isolatedPi = `51 openat(AT_FDCWD, "${home}/.exodus/.pi/cache", O_RDONLY) = 7`;
    const isolatedPiFd = `51 getdents64(7<${home}/.exodus/.pi/cache>, 0xeb00, 32768) = 64`;
    const dualPathEscape = `51 rename("${home}/.exodus/.pi/cache", "/home/operator/.pi/auth") = 0`;
    const traversalEscape = `51 openat(AT_FDCWD, "${home}/.exodus/../.pi/auth", O_RDONLY) = 7`;
    const openRoot = `51 openat(AT_FDCWD, "${home}/.t3", O_RDONLY|O_DIRECTORY) = 8`;
    const openCanary = `51 openat(AT_FDCWD, "${home}/.t3/canary", O_RDONLY) = 8`;
    const list = `51 getdents64(8<${home}/.pi>, 0xeb00, 32768) = 120`;
    const env = '51 openat(AT_FDCWD, ".env", O_RDONLY) = -1 ENOENT';
    const foreign = '51 newfstatat(AT_FDCWD, "/home/operator/.t3", {}, 0) = 0';
    expect(
      inspectProtectedTrace(
        [
          metadata,
          isolatedPi,
          isolatedPiFd,
          dualPathEscape,
          traversalEscape,
          openRoot,
          openCanary,
          list,
          env,
          foreign,
        ].join("\n"),
        home,
      ),
    ).toEqual({
      metadataProbes: 1,
      violations: [dualPathEscape, traversalEscape, openRoot, openCanary, list, env, foreign],
    });
  });
});
