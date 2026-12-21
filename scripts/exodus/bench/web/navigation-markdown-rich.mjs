// Usage: node scripts/exodus/bench/web/navigation-markdown-rich.mjs navigation|streaming-markdown|rich-wire
// Run from a frozen-lockfile install with Chromium (navigation/streaming-markdown) or pinned local Pi (rich-wire).
import * as HostProcess from "../../../../packages/shared/src/host/process/HostProcess.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const platform = HostProcess.Platform.defaultValue();
const arch = HostProcess.Architecture.defaultValue();
const root = NodePath.resolve(import.meta.dirname, "../../../..");
const metric = process.argv[2];
const configurations = {
  navigation: [
    "test/performance/architectureBaseline.browser.test.tsx",
    "measures KeepAliveViewHost switch scan cost",
  ],
  "streaming-markdown": [
    "test/domains/conversation/markdown/blocks/ChatMarkdown.browser.test.tsx",
    "streams the benchmark Markdown fixture",
  ],
  "rich-wire": [
    "test/execution/provider/host/AgentContextBudget.test.ts",
    "test/testkit/lifecycle/richContentEndToEnd.integration.test.ts",
    "agent context matches the committed budget|discovers structured views in a projectless Main",
  ],
};
if (!Object.hasOwn(configurations, metric))
  throw new Error("Choose navigation, streaming-markdown, or rich-wire.");
const fixture = configurations[metric].slice(0, -1);
const scenario = configurations[metric].at(-1);
const web = metric !== "rich-wire";
// This fixture targets the Linux hosted runner; don't fall back to a shared real profile.
const systemPath = [
  NodePath.dirname(process.execPath),
  NodePath.resolve(root, "node_modules/.bin"),
  "/usr/bin",
  "/bin",
].join(NodePath.delimiter);
const git = (...args) =>
  NodeChildProcess.spawnSync("git", ["-C", root, ...args], {
    env: {
      PATH: systemPath,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      LC_ALL: "C",
    },
    encoding: "utf8",
    timeout: 3000,
    maxBuffer: 8192,
  });
const tracked = git("ls-files", "--error-unmatch", "pins.json");
const head = tracked.status === 0 ? git("rev-parse", "--verify", "HEAD") : null;
const report = {
  schemaVersion: 1,
  metric,
  fixture,
  scenario,
  sourceSha: head?.status === 0 ? head.stdout.trim() : null,
  sourceStatus: head?.status === 0 ? "CHECKOUT_HEAD" : "NOT_VERIFIED",
  runtime: { node: process.version, os: platform, arch: arch, browser: null },
  warmup: {
    discardedRuns: 0,
    description:
      metric === "navigation"
        ? "Existing fixture warms four conversations."
        : metric === "streaming-markdown"
          ? "Syncs to rAF before streaming."
          : "Cold local fixture, no discarded warmup.",
  },
  measuredRepetitions: 0,
  samples: [],
  status: "NOT_VERIFIED",
};
const sample = (name, unit, value, extra = {}) =>
  report.samples.push({ name, unit, value, ...extra });
const parse = (log, tag) => {
  const marked = log.split(/\r?\n/).filter((l) => l.includes(tag + " "));
  if (marked.length !== 1)
    throw new Error("Expected one " + tag + " observation, got " + marked.length);
  return JSON.parse(marked[0].split(tag + " ").at(-1));
};
// Never send provider credentials, NODE_OPTIONS, real dotfiles or raw runner output downstream.
let profile;
let failure = "Could not initialize the isolated benchmark.";
function privateEnv() {
  if (platform !== "linux") {
    failure = "This isolated benchmark requires a Linux hosted runner.";
    throw new Error();
  }
  profile = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-bench-"));
  const subdir = (name) => {
    const path = NodePath.join(profile, name);
    NodeFS.mkdirSync(path, { mode: 0o700 });
    return path;
  };
  const env = {
    PATH: systemPath,
    HOME: subdir("home"),
    TMPDIR: subdir("tmp"),
    XDG_CONFIG_HOME: subdir("config"),
    XDG_DATA_HOME: subdir("data"),
    XDG_STATE_HOME: subdir("state"),
    XDG_CACHE_HOME: subdir("cache"),
    XDG_RUNTIME_DIR: subdir("run"),
    TZ: "UTC",
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    FORCE_COLOR: "0",
    CI: "1",
    NODE_DISABLE_COMPILE_CACHE: "1",
    VITE_EXODUS_BENCH: web ? "navigation-markdown" : "rich-wire",
  };
  if (web) {
    if (metric === "navigation" && process.env.EXODUS_BENCH_PROFILE === "1")
      env.VITE_EXODUS_BENCH_PROFILE = "1";
    const assets =
      process.env.PLAYWRIGHT_BROWSERS_PATH ??
      NodePath.join(NodeOS.homedir(), ".cache/ms-playwright");
    failure =
      "Chromium requires an installed browser cache at an absolute PLAYWRIGHT_BROWSERS_PATH.";
    if (!NodePath.isAbsolute(assets)) throw new Error();
    env.PLAYWRIGHT_BROWSERS_PATH = NodeFS.realpathSync(assets);
  } else {
    failure =
      "rich-wire requires an absolute EXODUS_TEST_PI_EXECUTABLE matching the repository platform pin.";
    const supplied = process.env.EXODUS_TEST_PI_EXECUTABLE;
    if (!supplied || !NodePath.isAbsolute(supplied)) throw new Error();
    const exe = NodeFS.realpathSync(supplied);
    const artifact = JSON.parse(NodeFS.readFileSync(NodePath.join(root, "pins.json"), "utf8")).pi
      .artifacts[platform + "-" + arch];
    if (
      !artifact ||
      NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(exe)).digest("hex") !==
        artifact.sha256
    )
      throw new Error();
    env.EXODUS_TEST_PI_EXECUTABLE = exe;
  }
  return env;
}

function runFixture(runner, args, env) {
  return new Promise((accept, reject) => {
    const proc = NodeChildProcess.spawn(process.execPath, [runner, ...args], {
      cwd: NodePath.resolve(root, web ? "apps/web" : "apps/server"),
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [],
      stderr = [];
    let bytes = 0,
      stopping = false,
      grace;
    const groupSignal = (sig) => {
      if (!proc.pid) return;
      try {
        process.kill(-proc.pid, sig);
      } catch (e) {
        if (e.code !== "ESRCH") throw e;
      }
    };
    const stop = (reason) => {
      if (stopping) return;
      stopping = true;
      failure = reason;
      groupSignal("SIGTERM");
      grace = setTimeout(() => {
        groupSignal("SIGKILL");
        // Close pipes even if a misbehaving grandchild has detached and kept a writer.
        proc.stdout.destroy();
        proc.stderr.destroy();
        proc.unref();
        reject(new Error());
      }, 3000);
    };
    const interrupted = () => stop("Benchmark interrupted before completion.");
    process.on("SIGTERM", interrupted);
    process.on("SIGINT", interrupted);
    const limit = setTimeout(() => stop("Benchmark exceeded its five-minute time limit."), 300_000);
    for (const [stream, dest] of [
      [proc.stdout, stdout],
      [proc.stderr, stderr],
    ]) {
      stream.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) return stop("Benchmark exceeded its diagnostic output limit.");
        dest.push(chunk);
      });
    }
    proc.once("error", () => {
      failure = "Could not start the local fixture runner.";
    });
    proc.once("close", (code, signal) => {
      clearTimeout(limit);
      clearTimeout(grace);
      process.off("SIGTERM", interrupted);
      process.off("SIGINT", interrupted);
      // Detached benchmark descendants must not outlive a graceful stop of the leader.
      if (stopping) groupSignal("SIGKILL");
      if (stopping || code !== 0) {
        if (!stopping && (Number.isInteger(code) || signal))
          failure = "Fixture failed (" + (Number.isInteger(code) ? "exit " + code : signal) + ").";
        return reject(new Error());
      }
      accept(
        Buffer.concat(stdout).toString("utf8") + "\n" + Buffer.concat(stderr).toString("utf8"),
      );
    });
  });
}
try {
  const env = privateEnv();
  failure = "Fixture runner failed; inspect the named local test separately.";
  // Resolve Vite+'s own Vitest without starting the package manager in a fresh HOME.
  const fromCli = NodeModule.createRequire(import.meta.resolve("vite-plus/bin"));
  const manifest = fromCli.resolve("vitest/package.json");
  const runner = NodePath.resolve(NodePath.dirname(manifest), fromCli(manifest).bin.vitest);
  const log = await runFixture(
    runner,
    [
      "run",
      ...(web ? ["--project", "browser"] : []),
      ...fixture,
      "-t",
      scenario,
      "--maxWorkers=1",
      "--silent=false",
      "--reporter=verbose",
    ],
    env,
  );
  failure = "Fixture observations were missing, malformed, or inconsistent.";
  if (metric === "rich-wire") {
    const tags = ["[EXODUS_BENCH_RICH_CATALOG]", "[EXODUS_BENCH_RICH_WIRE]"];
    const counts = tags.map(
      (tag) => log.split(/\r?\n/).filter((line) => line.includes(tag + " ")).length,
    );
    if (!counts.every((n) => n === 1)) {
      failure = "Unexpected rich-wire marker counts (catalog, wire): " + counts.join(", ") + ".";
      throw new Error();
    }
    const catalog = parse(log, "[EXODUS_BENCH_RICH_CATALOG]");
    const wire = parse(log, "[EXODUS_BENCH_RICH_WIRE]");
    sample("hostCatalog", "utf8_bytes", catalog.catalogBytes, { toolCount: catalog.toolCount });
    for (const t of catalog.richTools) sample(t.name, "utf8_bytes", t.bytes);
    for (const [key, value] of Object.entries(wire)) sample(key, "utf8_bytes", value);
    sample("modelTokensPerPhase", "tokens", null, {
      status: "NOT_VERIFIED",
      reason:
        "Local responder has synthetic usage and no authoritative model tokenizer; bytes/4 is not a measurement.",
    });
    sample("providerContinuationAfterSubmit", "utf8_bytes", null, {
      status: "NOT_VERIFIED",
      reason: "A committed Host action is not a model continuation request.",
    });
  } else if (metric === "navigation") {
    const r = parse(log, "[EXODUS_BENCH_NAVIGATION]");
    report.runtime.browser = r.browser;
    sample("viewport", "px", r.viewport);
    const syncDurations = r.switchSamples.map((s) => s.syncMs).toSorted((a, b) => a - b);
    sample(
      "mixed24.switchSyncP95",
      "ms",
      syncDurations[Math.ceil(syncDurations.length * 0.95) - 1],
    );
    // There are only two true Space changes; keep the actual samples, not a purported distribution.
    for (const kind of ["toEmptySpace", "returnToWarmSpace", "sameSpaceView"]) {
      const rows = r.switchSamples.filter((s) => s.kind === kind);
      if (rows.length !== (kind === "sameSpaceView" ? 22 : 1))
        throw new Error("Unexpected switch sequence.");
      for (const [name, unit] of [
        ["syncMs", "ms"],
        ["toFrameMs", "ms"],
        ["portalElementWalkers", "count"],
      ]) {
        sample(
          kind + "." + name,
          unit,
          rows.map((s) => s[name]),
        );
      }
    }
    sample("longTasks", "ms", r.longTaskMs, {
      status: r.longTaskMs === null ? "NOT_VERIFIED" : "MEASURED",
    });
    if (r.profile) sample("switchProfile", "samples", r.profile);
  } else {
    const r = parse(log, "[EXODUS_BENCH_STREAMING_MARKDOWN]");
    report.runtime.browser = r.browser;
    sample("fixtureSize", "utf8_bytes", r.utf8Bytes);
    sample("chunkSize", "characters", r.chunkCharacters);
    sample("animationFrameIntervals", "ms", r.frames);
    const sorted = r.frames.toSorted((a, b) => a - b);
    if (sorted.length === 0) throw new Error("No measured animation frames.");
    sample("frameIntervalP95", "ms", sorted[Math.ceil(sorted.length * 0.95) - 1]);
    sample(
      "meanObservedFrameRate",
      "frames_per_second",
      (1000 * sorted.length) / sorted.reduce((a, b) => a + b, 0),
    );
    sample("frameIntervalsOver50ms", "count", r.frames.filter((ms) => ms > 50).length);
    sample("frameIntervalsOver16_7ms", "count", r.frames.filter((ms) => ms > 16.7).length);
    for (const name of [
      "closedBlocks",
      "wholeDocumentFallbacks",
      "parseMisses",
      "closedBlockReparses",
      "traversals",
      "closedHastRewalks",
      "closedVisitedNodes",
    ]) {
      const unresolved =
        r.wholeDocumentFallbacks > 0 &&
        ["closedBlockReparses", "closedHastRewalks", "closedVisitedNodes"].includes(name);
      sample(
        name,
        "count",
        r[name],
        unresolved
          ? {
              status: "NOT_VERIFIED",
              reason:
                "Counts only exact closed-block sources; document-wide fallback frames are reported separately.",
            }
          : {},
      );
    }
  }
  report.measuredRepetitions = 1;
  report.status = "MEASURED";
} catch {
  report.reason = failure;
  process.exitCode = 1;
} finally {
  if (profile) {
    try {
      NodeFS.rmSync(profile, { recursive: true, force: true });
    } catch {
      report.status = "NOT_VERIFIED";
      report.reason = "Could not completely remove the private benchmark profile.";
      process.exitCode = 1;
    }
  }
}
console.log(JSON.stringify(report));
