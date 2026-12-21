import { machine } from "./bench-startup-options.mjs";
import {
  verifyInstalledBenchmarkRenderer,
  waitForInstalledBenchmarkWindow,
} from "./bench-installed-renderer.mjs";
import * as NodeAssert from "node:assert/strict";
import { test } from "vite-plus/test";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import { startup, withProfile, withServer } from "./bench-startup.mjs";
import { memory, processIdentity, sampleProcesses, validateJourney } from "./bench-idle-memory.mjs";
const assert = NodeAssert.default;
const { mkdtemp, rm, writeFile } = NodeFSP;
const os = NodeOS;
const path = NodePath;
async function withFixture(fn, valid = true, validOwner = true, withChild = false) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "exodus-bench-selftest-"));
  try {
    const entry = path.join(dir, "fixture.mjs");
    await writeFile(
      entry,
      `
   import {spawn} from "node:child_process";import {mkdirSync,writeFileSync} from "node:fs";import path from "node:path";import http from "node:http";import {Worker} from "node:worker_threads";
   const kid=${withChild} ? spawn(process.execPath,["-e","setInterval(()=>{},1e4)"],{stdio:"ignore"}) : undefined;
   const w=new Worker("setInterval(()=>{},1e4)",{eval:true});const srv=http.createServer((req,res)=>{
    if(req.url!=="/.well-known/t3/environment"||process.env.E02_SHOULD_NOT_COPY||process.env.EXODUS_DISABLE_AUTO_UPDATE!=="true"||process.env.EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD!=="false") {res.writeHead(403);return res.end();}
    res.setHeader("content-type","application/json");res.end(JSON.stringify(${valid ? '{"environmentId":"test-only"}' : '{"status":"ready"}'}));
   });srv.listen(Number(process.env.EXODUS_PORT),"127.0.0.1");const state=path.join(process.env.EXODUS_HOME,"userdata");mkdirSync(state,{recursive:true});writeFileSync(path.join(state,"server-runtime.json"),JSON.stringify({pid:${validOwner} ? process.pid : process.pid+10,port:Number(process.env.EXODUS_PORT),ownerId:"bench-owner"}));process.on("SIGTERM",()=>{srv.closeAllConnections();srv.close();kid?.kill();void w.terminate();});
  `,
    );
    return await fn({
      mode: "server",
      repo: dir,
      serverEntry: entry,
      runs: 2,
      idleSeconds: 1,
      timeoutMs: 3000,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("host-startup accepts only the production descriptor route, keeps host secrets out, and distinguishes ready from paint", async () => {
  process.env.E02_SHOULD_NOT_COPY = "synthetic-sentinel";
  try {
    const result = await withFixture(startup);
    if (process.env.EXODUS_BENCH_DIAGNOSTIC) console.info(JSON.stringify(result));
    assert.equal(result.schemaVersion, 1);
    assert.deepEqual(
      result.samples.map((x) => x.name),
      ["serverDescriptorReady", "serverDescriptorReady"],
    );
    assert(result.samples.every((x) => x.value > 0));
    assert.equal(result.sourceSha, null);
    assert.match(result.artifactSha256, /^[a-f0-9]{64}$/);
  } finally {
    delete process.env.E02_SHOULD_NOT_COPY;
  }
});
test("a 200 response alone is not readiness", async () => {
  await assert.rejects(
    withFixture((a) => withServer({ ...a, timeoutMs: 250 }, () => assert.fail("not ready")), false),
    /deadline/,
  );
});
// The required process accounting or shell is platform-specific.
test.skipIf(machine.platform !== "linux")(
  "Linux counts a SQLite-like worker thread only within server RSS, no phantom post-work scenarios",
  async () => {
    const result = await withFixture((a) => memory({ ...a, runs: 1 }));
    if (process.env.EXODUS_BENCH_DIAGNOSTIC) console.info(JSON.stringify(result));
    assert.equal(result.metric, "idle-memory");
    assert.equal(result.status, "partial");
    assert.equal(result.groups[0].roles.server.processes, 1);
    assert(result.groups[0].roles.server.threads >= 2);
    assert(result.groups[0].totalRssKiB > 0);
    assert.equal(result.groups[0].totalRssKiB, result.groups[0].roles.server.rssKiB);
    assert(result.samples.every((x) => x.scenario === "cold-idle"));
    assert(result.prerequisites.some((x) => x.includes("server-only")));
  },
);
// The required process accounting or shell is platform-specific.
test.skipIf(machine.platform !== "linux")(
  "missing process has no zero-memory success",
  async () => {
    const s = await sampleProcesses(999999999, "server");
    assert.equal(s.status, "partial");
    assert.equal(s.totalRssKiB, null);
  },
);
test("process identity is robust to spaces and right parentheses in process names", () => {
  const vals = ["S", "123", ...Array(17).fill("0"), "42"];
  assert.deepEqual(processIdentity("78 (weird ) name) " + vals.join(" ")), {
    ppid: 123,
    start: "42",
  });
});

test("post-work cannot be credited for four aliases or merely closed terminal tabs", () => {
  const four = Array.from({ length: 4 }, (_, i) => ({
    open: "button",
    markerText: "fixture message " + i,
  }));
  const terminal = { open: "create", focus: "focus", closeView: "close-tab" };
  const ok = { conversations: four, terminals: [terminal, terminal], idleReady: "idle" };
  assert.doesNotThrow(() => validateJourney(ok));
  assert.throws(
    () => validateJourney({ ...ok, conversations: [four[0], four[0], four[1], four[2]] }),
    /distinct/,
  );
  assert.throws(
    () => validateJourney({ ...ok, terminals: [{ closeView: "close" }, { closeView: "close" }] }),
    /real terminals/,
  );
});

test("a descriptor from a different bootstrap owner never qualifies", async () => {
  await assert.rejects(
    withFixture(
      (a) => withServer({ ...a, timeoutMs: 300 }, () => assert.fail("not owned")),
      true,
      false,
    ),
    /deadline/,
  );
});
// The required process accounting or shell is platform-specific.
test.skipIf(machine.platform !== "linux")(
  "one actually spawned child is counted, the unrelated test runner is not",
  async () => {
    const snap = await withFixture(
      (a) => withServer(a, (ctx) => sampleProcesses(ctx.pid, "server")),
      true,
      true,
      true,
    );
    assert.equal(snap.processes, 2);
    assert.equal(snap.roles["other-owned"].processes, 1);
    assert.equal(snap.totalRssKiB, snap.roles.server.rssKiB + snap.roles["other-owned"].rssKiB);
  },
);

// The required process accounting or shell is platform-specific.
test.skipIf(machine.platform === "win32")(
  "fixture shell supports login probing and a live stdin shell without importing a user's profile",
  async () => {
    await withProfile(async ({ env }) => {
      for (const [args, input, wanted] of [
        [["-ilc", "printf login-ready"], "", "login-ready"],
        [[], "printf pty-ready; exit\n", "pty-ready"],
      ]) {
        const result = NodeChildProcess.spawnSync(env.SHELL, args, {
          env,
          input,
          timeout: 2000,
          encoding: "utf8",
        });
        assert.equal(result.status, 0);
        assert.equal(result.stdout, wanted);
      }
    });
  },
);

test("desktop CLI reports only safe failure stages, including nested UI failures", async (t) => {
  const fs = await import("node:fs/promises"),
    path = await import("node:path"),
    os = await import("node:os");
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "desktop-private-stage-"));
  t.onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("./bench-startup.mjs", import.meta.url));
  const file = path.join(root, "private-executable");
  const run = (stage, flags = []) => {
    const p = spawnSync(
      process.execPath,
      [script, "--mode", "desktop", "--repo", root, "--executable", file, ...flags],
      { encoding: "utf8", timeout: 4000, env: { PATH: process.env.PATH, TMPDIR: root } },
    );
    assert.equal(p.status, 1);
    assert.equal(p.stderr.trim(), "desktop-bench:failed:" + stage);
    assert.deepEqual(JSON.parse(p.stdout), {
      schemaVersion: 1,
      metric: "host-startup",
      status: "not_verified",
      failureStage: stage,
      samples: [],
    });
  };
  run("arguments", ["--path-not-an-option"]);
  run("executable");
  await fs.writeFile(file, "fixture never executed", { mode: 0o700 });
  run("playwright-import");
  const dependency = path.join(root, "apps/web/node_modules/playwright");
  await fs.mkdir(dependency, { recursive: true });
  const driver = (launch) =>
    fs.writeFile(
      path.join(dependency, "index.js"),
      "const fail=()=>{throw Error('sensitive-path-and-ticket')};exports._electron={launch:" +
        launch +
        "}",
    );
  await driver("fail");
  run("xvfb-authority", ["--native-workload"]);
  run("electron-launch");
  await driver("()=>({firstWindow:fail,close(){}})");
  run("first-window");
  await driver("()=>({firstWindow:()=>({locator:fail}),close(){}})");
  run("actionable-ui");
  await driver(
    "()=>({firstWindow:()=>({locator:()=>({first:()=>({click(){}})}),evaluate:fail}),close(){}})",
  );
  run("renderer-readiness");
});

const appWindow = (url, closed = false) => ({ url: () => url, isClosed: () => closed });
const appWindows = (windows, exitCode = null) => ({
  process: () => ({ exitCode, signalCode: null }),
  windows,
});

test("native benchmark waits past a connecting splash and ignores closed app pages", async () => {
  const splash = appWindow("data:text/html,Connecting");
  const stale = appWindow("exodus://app/old", true);
  const real = appWindow("exodus://app/");
  let polls = 0;
  const app = appWindows(() => (++polls > 1 ? [splash, stale, real] : [splash, stale]));
  assert.equal(await waitForInstalledBenchmarkWindow(app, 200), real);
  assert(polls > 1);
});

test("native benchmark does not accept a splash alone as readiness", async () => {
  const splash = appWindow("data:text/html,Connecting");
  const stale = appWindow("exodus://app/old", true);
  await assert.rejects(
    waitForInstalledBenchmarkWindow(
      appWindows(() => [splash, stale]),
      20,
    ),
    /window deadline exceeded/,
  );
});

test("native benchmark refuses ambiguous windows and an exited owner", async () => {
  const first = appWindow("exodus://app/");
  const extra = appWindow("exodus://app/other");
  await assert.rejects(
    waitForInstalledBenchmarkWindow(
      appWindows(() => [first, extra]),
      200,
    ),
    /Expected one installed application window/,
  );
  await assert.rejects(
    waitForInstalledBenchmarkWindow(
      appWindows(() => [first], 1),
      200,
    ),
    /Electron exited/,
  );
});

test("renderer attestation refuses a page no longer owned by the app", async () => {
  await assert.rejects(
    verifyInstalledBenchmarkRenderer({
      app: appWindows(() => []),
      page: appWindow("exodus://app/stale"),
      executable: "/opt/Exodus/exodus",
    }),
    /app.windows\(\).includes\(page\)/,
  );
});
