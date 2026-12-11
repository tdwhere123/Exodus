// host-startup: isolate process/profile, not the OS page cache. Never start a model to measure readiness.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodeEvents from "node:events";
import * as NodeNet from "node:net";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeTimersPromises from "node:timers/promises";
import {
  verifyInstalledBenchmarkRenderer,
  waitForInstalledBenchmarkWindow,
} from "./bench-installed-renderer.mjs";
import { atStage, machine, pathToFileURL, report, runProbe } from "./bench-startup-options.mjs";
const { spawn } = NodeChildProcess;
const { createHash } = NodeCrypto;
const { access, mkdir, mkdtemp, readFile, rm, writeFile } = NodeFSP;
const { createReadStream } = NodeFS;
const { once } = NodeEvents;
const { createServer } = NodeNet;
const { createRequire } = NodeModule;
const os = NodeOS;
const path = NodePath;
const { performance } = NodePerfHooks;
const { setTimeout: sleep } = NodeTimersPromises;

export const descriptorPath = "/.well-known/t3/environment";
const elapsed = (start) => Math.round((performance.now() - start) * 100) / 100;
async function ephemeralPort() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const port = s.address().port;
  await new Promise((res) => s.close(res));
  return port;
}
export async function withProfile(operation, opts = {}) {
  const profile = await mkdtemp(path.join(os.tmpdir(), "exodus-bench-"));
  try {
    for (const name of ["tmp", "xdg", "home", "app", "runtime"])
      await mkdir(path.join(profile, name), { mode: 0o700 });
    const home = path.join(profile, "home");
    const env = {
      PATH:
        path.dirname(process.execPath) +
        path.delimiter +
        (machine.platform === "win32"
          ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32")
          : "/usr/bin:/bin"),
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(profile, "app"),
      LOCALAPPDATA: path.join(profile, "app"),
      TMPDIR: path.join(profile, "tmp"),
      TEMP: path.join(profile, "tmp"),
      TMP: path.join(profile, "tmp"),
      XDG_DATA_HOME: path.join(profile, "xdg", "data"),
      XDG_STATE_HOME: path.join(profile, "xdg", "state"),
      XDG_CONFIG_HOME: path.join(profile, "xdg", "config"),
      XDG_CACHE_HOME: path.join(profile, "xdg", "cache"),
      XDG_RUNTIME_DIR: path.join(profile, "runtime"),
      EXODUS_HOME: path.join(profile, "home", ".exodus"),
      EXODUS_TELEMETRY_ENABLED: "false",
      EXODUS_DISABLE_AUTO_UPDATE: "true",
      EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
      EXODUS_HOST: "127.0.0.1",
      EXODUS_NO_BROWSER: "1",
      GIT_CONFIG_NOSYSTEM: "1",
      LANG: "C.UTF-8",
      NO_COLOR: "1",
    };
    if (machine.platform !== "win32") {
      env.SHELL = path.join(profile, "login-shell");
      await writeFile(
        env.SHELL,
        '#!/bin/sh\ncase "$1" in -ilc|-lic|-lc|-c) exec /bin/sh -c "$2";; esac\nexec /bin/sh\n',
        { mode: 0o700 },
      );
    }
    env.EXODUS_PI_AGENT_DIR = env.PI_CODING_AGENT_DIR = path.join(env.EXODUS_HOME, "pi", "agent");
    env.PI_CODING_AGENT_SESSION_DIR = path.join(env.EXODUS_HOME, "pi", "sessions");
    if (machine.platform === "win32") {
      env.SystemRoot = process.env.SystemRoot;
      env.ComSpec = process.env.ComSpec;
    }
    if (opts.desktop && process.env.DISPLAY) env.DISPLAY = process.env.DISPLAY;
    return await operation({ profile, env });
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
}
export async function sha(file) {
  await access(file);
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}
export async function withServer({ repo, serverEntry, timeoutMs = 45000 }, use) {
  const entry = path.resolve(serverEntry ?? path.join(repo, "apps/server/dist/bin.mjs"));
  const artifactSha256 = await sha(entry);
  return withProfile(async ({ env }) => {
    const port = await ephemeralPort();
    const t0 = performance.now();
    const child = spawn(process.execPath, [entry, "serve", "--mode", "web", "--no-browser"], {
      cwd: repo,
      stdio: "ignore",
      env: { ...env, EXODUS_PORT: String(port) },
    });
    const exit = once(child, "close").then(
      () => true,
      () => true,
    );
    let closed = false;
    void exit.then(() => {
      closed = true;
    });
    try {
      const deadline = t0 + timeoutMs;
      while (performance.now() < deadline) {
        if (closed) break;
        let desc, owner;
        try {
          const r = await fetch("http://127.0.0.1:" + port + descriptorPath, {
            redirect: "error",
            signal: AbortSignal.timeout(500),
          });
          if (r.ok) {
            desc = await r.json();
            owner = JSON.parse(
              await readFile(path.join(env.EXODUS_HOME, "userdata", "server-runtime.json"), "utf8"),
            );
          }
        } catch {
          /* still booting */
        }
        if (
          typeof desc?.environmentId === "string" &&
          desc.environmentId.length &&
          owner?.pid === child.pid &&
          owner.port === port &&
          typeof owner.ownerId === "string" &&
          owner.ownerId.length &&
          !closed
        )
          return await use({
            pid: child.pid,
            isRunning: () => !closed,
            artifactSha256,
            readyMs: elapsed(t0),
            endpoint: descriptorPath,
            sqlite: "worker threads included in server RSS, not separate processes",
          });
        await sleep(20);
      }
      throw Error(
        closed
          ? "Server exited before a valid environment descriptor"
          : "Server readiness deadline exceeded",
      );
    } finally {
      if (!closed) child.kill("SIGTERM");
      if (!(await Promise.race([exit, sleep(2000, false, { ref: false })]))) {
        child.kill("SIGKILL");
        await exit;
      }
    }
  });
}
export async function withDesktop(
  {
    repo,
    executable,
    desktopMain,
    nativeWorkload = false,
    observeSockets,
    selector = '[data-slot="onboarding-flow"][data-status="ready"] button:enabled',
    timeoutMs = 45000,
  },
  use,
) {
  const artifactSha256 = await atStage("executable", async () => {
    await access(executable, NodeFS.constants.X_OK);
    return sha(executable);
  });
  const electron = await atStage(
    "playwright-import",
    () => createRequire(path.resolve(repo, "apps/web/package.json"))("playwright")._electron,
  );
  return atStage("profile", () =>
    withProfile(
      async ({ env, profile }) => {
        const args = [
          ...(desktopMain ? [path.resolve(desktopMain)] : []),
          "--user-data-dir=" + path.join(profile, "chromium"),
        ];
        if (nativeWorkload)
          await atStage("xvfb-authority", async () => {
            // Only the one-time X server started by this benchmark job; never reuse a personal cookie.
            const root = process.env.RUNNER_TEMP;
            const auth = process.env.EXODUS_BENCH_XAUTHORITY;
            if (
              !root ||
              !auth ||
              !path.isAbsolute(root) ||
              !path.isAbsolute(auth) ||
              process.env.XAUTHORITY !== auth ||
              !/^:\d+(?:\.\d+)?$/.test(env.DISPLAY ?? "") ||
              !/^exodus-xvfb-[A-Za-z0-9]+\/authority$/.test(path.relative(root, auth)) ||
              (await NodeFSP.realpath(root)) !== root ||
              (await NodeFSP.realpath(auth)) !== auth
            )
              throw Error("Expected a private runner Xvfb authority");
            const parent = await NodeFSP.stat(path.dirname(auth)),
              file = await NodeFSP.stat(auth);
            if (
              !parent.isDirectory() ||
              !file.isFile() ||
              parent.uid !== process.getuid() ||
              file.uid !== process.getuid() ||
              parent.mode & 0o077 ||
              file.mode & 0o077 ||
              file.nlink !== 1 ||
              file.size === 0 ||
              process.getuid() === 0
            )
              throw Error("Private non-root runner Xvfb authority required");
            env.XAUTHORITY = auth;
          });
        const wallStartMs = Date.now();
        const t0 = performance.now();
        const app = await atStage("electron-launch", () =>
          electron.launch({
            executablePath: path.resolve(executable),
            chromiumSandbox: true,
            args,
            env,
            cwd: repo,
            timeout: timeoutMs,
          }),
        );
        let socketObserver;
        try {
          socketObserver = observeSockets?.(app.context());
          const page = await atStage("first-window", () =>
            nativeWorkload
              ? waitForInstalledBenchmarkWindow(app, timeoutMs)
              : app.firstWindow({ timeout: timeoutMs }),
          );
          // A blank window, splash screen or hotkey-only surface is not ready. Trial means no write.
          await atStage("actionable-ui", () =>
            page.locator(selector).first().click({ trial: true, timeout: timeoutMs }),
          );
          const actionableMs = elapsed(t0);
          const perf = await atStage("renderer-readiness", () =>
            page.evaluate(() => ({
              navigationStart: performance.timeOrigin,
              paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
            })),
          );
          return await use({
            pid: app.process().pid,
            isRunning: () => app.process().exitCode === null && !app.process().signalCode,
            artifactSha256,
            actionableMs,
            selector,
            rendererFcpAfterNavigationMs: perf.paint,
            fcpAfterLaunchWallApproxMs:
              perf.paint === null
                ? null
                : Math.round(perf.navigationStart + perf.paint - wallStartMs),
            app,
            page,
            socketObserver,
            profile,
            env, // Private allowlisted launch environment; never serialize into measurements.
            executable: path.resolve(executable),
          });
        } finally {
          socketObserver?.dispose();
          await atStage("cleanup", () => app.close());
        }
      },
      { desktop: true },
    ),
  );
}
export async function startup(args) {
  const samples = [];
  let artifactSha256;
  for (let run = 1; run <= args.runs; run++) {
    if (args.mode === "server")
      await atStage("server-readiness", () =>
        withServer(args, (v) => {
          artifactSha256 = v.artifactSha256;
          samples.push({ run, name: "serverDescriptorReady", value: v.readyMs, unit: "ms" });
        }),
      );
    else
      await withDesktop(args, async (v) => {
        if (args.nativeWorkload)
          await atStage("renderer-verification", () => verifyInstalledBenchmarkRenderer(v));
        artifactSha256 = v.artifactSha256;
        samples.push({ run, name: "windowActionable", value: v.actionableMs, unit: "ms" });
        if (v.rendererFcpAfterNavigationMs !== null)
          samples.push({
            run,
            name: "rendererNavigationToFcp",
            value: v.rendererFcpAfterNavigationMs,
            unit: "ms",
          });
        if (v.fcpAfterLaunchWallApproxMs !== null)
          samples.push({
            run,
            name: "launchToFcpWallApproximation",
            value: v.fcpAfterLaunchWallApproxMs,
            unit: "ms",
          });
      });
  }
  return {
    ...report("host-startup", args, samples),
    artifactSha256,
    definition:
      "fresh private profile/process; OS file caches not cleared; descriptor HTTP readiness and Electron first actionable control are separate; Playwright trial does not measure first user click latency",
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runProbe("host-startup", startup);
}
