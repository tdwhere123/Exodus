// Hosted Linux recipe after a regular `(cd apps/web && vp build)`:
// node scripts/exodus/bench/web/bench-first-load-host.mjs 5   # repeat in a second invocation
// --fixture-check verifies the disposable Host/SQLite/pairing only, never first-load timings.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeNet from "node:net";
import * as NodeEvents from "node:events";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeURL from "node:url";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeReadline from "node:readline";
import * as NodeSqlite from "node:sqlite";
import { chromium } from "playwright-core";
import { measureFirstLoad } from "./bench-first-load.mjs";
import { profileDatabaseIncompatibility } from "../../../../apps/server/src/platform/sqlite/releaseDatabaseFormat.ts";

const root = NodeURL.fileURLToPath(new URL("../../../../", import.meta.url));
const cli = NodePath.join(root, "apps/server/src/composition/startup/bin.ts");
const fixtureCheck = process.argv[2] === "--fixture-check";
const repetitions = Number(process.argv[2] ?? 5);
const dist = NodePath.join(root, "apps/web/dist");
const homeBot = "first-load fixture";

async function seed(home) {
  // Reuse the real release smoke DB, whose two persisted histories contain no personal data.
  const userdata = NodePath.join(home, "userdata");
  await NodeFSP.mkdir(userdata, { recursive: true });
  const dbPath = NodePath.join(userdata, "statev2.sqlite");
  const fixture = NodePath.join(root, "scripts/fixtures/desktop-launch/statev2.sqlite");
  const incompatible = profileDatabaseIncompatibility(fixture, true);
  if (incompatible) throw Error(incompatible);
  await NodeFSP.copyFile(fixture, dbPath);
  const db = new NodeSqlite.DatabaseSync(dbPath);
  try {
    const at = "2026-10-27T10:00:00.000Z";
    db.exec("PRAGMA foreign_keys=ON; BEGIN");
    db.prepare(
      "INSERT INTO exodus_bots (bot_id,name,identity_color,lifecycle,is_main,version,created_at,updated_at) VALUES ('b2-main',?,'#73786a','active',1,1,?,?)",
    ).run(homeBot, at, at);
    db.prepare(
      "INSERT INTO exodus_conversations (conversation_id,kind,bot_id,version,created_at,updated_at) VALUES ('b2-conversation','main','b2-main',1,?,?)",
    ).run(at, at);
    db.prepare(
      "INSERT INTO exodus_execution_bindings (binding_id,conversation_id,bot_id,kind,generation,cwd,thread_id,status,version,created_at,updated_at) VALUES ('b2-binding','b2-conversation','b2-main','bot_main',1,?,'launch-check-other','valid',1,?,?)",
    ).run(home, at, at);
    db.prepare(
      "INSERT INTO exodus_current_bindings (binding_id,conversation_id,bot_id,binding_kind,version,updated_at) VALUES ('b2-binding','b2-conversation','b2-main','bot_main',1,?)",
    ).run(at);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  // No requests are submitted, and provider discovery should not start real providers.
  await NodeFSP.writeFile(
    NodePath.join(userdata, "settings.json"),
    JSON.stringify({
      providerInstances: Object.fromEntries(
        ["codex", "claudeAgent", "cursor", "grok", "muse", "pi", "opencode", "antigravity"].map(
          (driver) => [driver, { driver, enabled: false }],
        ),
      ),
    }),
  );
}

let phase = "production build and argument preflight";
async function main() {
  if (HostProcess.Platform.defaultValue() !== "linux")
    throw Error("This hosted fixture is Linux-only");
  if (!fixtureCheck && (!Number.isInteger(repetitions) || repetitions < 2 || repetitions > 100))
    throw Error("Use 2–100 repetitions or --fixture-check");
  if (!fixtureCheck) await NodeFSP.access(NodePath.join(dist, "index.html"));
  const tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-t00-b2-"));
  let host, browser, hostDone;
  try {
    const home = NodePath.join(tmp, "profile");
    phase = "building the temporary release DB fixture";
    await seed(home);
    const probe = NodeNet.createServer();
    probe.listen(0, "127.0.0.1");
    await NodeEvents.once(probe, "listening");
    const port = probe.address().port;
    await new Promise((r) => probe.close(r));
    const origin = "http://127.0.0.1:" + port;
    const local = (u) => new URL(u).host === new URL(origin).host;
    const env = {
      HOME: tmp,
      PATH: [NodePath.dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(
        NodePath.delimiter,
      ),
      XDG_CONFIG_HOME: NodePath.join(tmp, "config"),
      XDG_CACHE_HOME: NodePath.join(tmp, "cache"),
      XDG_DATA_HOME: NodePath.join(tmp, "data"),
      XDG_RUNTIME_DIR: NodePath.join(tmp, "run"),
      TMPDIR: NodePath.join(tmp, "tmp"),
      EXODUS_HOME: home,
      EXODUS_DISABLE_AUTO_UPDATE: "true",
      EXODUS_TELEMETRY_ENABLED: "false",
      EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
    };
    await Promise.all(
      [
        env.XDG_CONFIG_HOME,
        env.XDG_CACHE_HOME,
        env.XDG_DATA_HOME,
        env.XDG_RUNTIME_DIR,
        env.TMPDIR,
      ].map((p) => NodeFSP.mkdir(p, { mode: 0o700 })),
    );
    phase = "starting the disposable loopback Host";
    host = NodeChildProcess.spawn(
      process.execPath,
      [
        cli,
        "serve",
        "--mode",
        "web",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--no-browser",
      ],
      { cwd: tmp, env, stdio: ["ignore", "pipe", "ignore"] },
    );
    // A default CLI pairing is read-only. Use the disposable Host's own one-use
    // startup link, as in the production Main journey. Never log the stream.
    const startup = Promise.withResolvers();
    const lines = NodeReadline.createInterface({ input: host.stdout });
    lines.on("line", (line) => {
      const link = /(?:Pairing URL|pairingUrl):\s*(\S+)/i.exec(line)?.[1];
      if (link) startup.resolve(link);
    });
    hostDone = NodeEvents.once(host, "exit");
    let ready = false;
    for (let i = 0; i < 150; i++) {
      if (host.exitCode !== null || host.signalCode !== null)
        throw Error("Disposable source Host exited before its readiness check");
      try {
        const response = await fetch(origin + "/.well-known/t3/environment", {
          signal: AbortSignal.timeout(1000),
        });
        if (response.ok && typeof (await response.json()).environmentId === "string") {
          ready = true;
          break;
        }
      } catch {}
      await NodeTimersPromises.setTimeout(200);
    }
    if (!ready) throw Error("Disposable source Host did not become ready");
    phase = "waiting for the Host startup link";
    const pairUrl = await Promise.race([
      startup.promise,
      hostDone.then(() => null),
      NodeTimersPromises.setTimeout(30000, null, { ref: false }),
    ]);
    if (!pairUrl) throw Error("Missing Host startup link");
    const link = new URL(pairUrl);
    if (
      link.origin !== origin ||
      link.pathname !== "/pair" ||
      !new URLSearchParams(link.hash.slice(1)).has("token")
    )
      throw Error("Invalid local startup link");
    if (fixtureCheck) {
      console.log(
        JSON.stringify({
          fixture: "first-load synthetic release Main",
          host: "ready",
          officialPairing: "issued",
          status: "fixture-only",
          timing: "NOT_VERIFIED",
        }),
      );
      return;
    }
    phase = "launching the private browser";
    const binary = process.env.EXODUS_BENCH_CHROMIUM;
    if (binary && !NodePath.isAbsolute(binary)) throw Error("Chromium path must be absolute");
    browser = await chromium.launch({
      env,
      headless: true,
      ...(process.env.EXODUS_BENCH_CHROMIUM
        ? { executablePath: process.env.EXODUS_BENCH_CHROMIUM }
        : {}),
    });
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", (route) =>
      !/^https?:/.test(route.request().url()) || local(route.request().url())
        ? route.continue()
        : route.abort(),
    );
    await context.routeWebSocket("**/*", (route) =>
      local(route.url()) ? route.connectToServer() : route.close(),
    );
    const page = await context.newPage();
    phase = "redeeming the one-use browser link";
    // Do not expose the one-use token or persisted cookies in logs, command arguments or outputs.
    try {
      await page.goto(pairUrl, { waitUntil: "commit" });
      await page.waitForURL((u) => u.pathname !== "/pair", { timeout: 30000 });
    } catch {
      throw Error("Standard browser pairing did not complete");
    }
    await page
      .getByRole("button", { name: new RegExp(homeBot) })
      .first()
      .click({ timeout: 30000 });
    await page
      .getByText("A second thread so the sidebar has a list.", { exact: true })
      .waitFor({ timeout: 30000 });
    // State never leaves this process and belongs to the temporary fixture authenticated just above.
    const state = await context.storageState({ indexedDB: true });
    const url = new URL(page.url());
    if (
      url.origin !== origin ||
      url.pathname === "/pair" ||
      url.searchParams.has("token") ||
      new URLSearchParams(url.hash.slice(1)).has("token")
    )
      throw Error("Expected paired Main");
    await context.close();
    phase = "measuring a cold-context production Main";
    const measurementEnv = { ...env };
    for (const name of ["EXODUS_BENCH_SOURCE_SHA", "EXODUS_BENCH_SOURCE_VERIFY"])
      if (process.env[name]) measurementEnv[name] = process.env[name];
    await measureFirstLoad({
      browser,
      url,
      folder: dist,
      state,
      expectedMessage: "A second thread so the sidebar has a list.",
      count: repetitions,
      env: measurementEnv,
    });
  } finally {
    if (browser) await browser.close();
    if (host && hostDone && host.exitCode === null && host.signalCode === null) {
      host.kill("SIGTERM");
      const force = setTimeout(() => host.kill("SIGKILL"), 10000);
      try {
        await hostDone;
      } finally {
        clearTimeout(force);
      }
    }
    await NodeFSP.rm(tmp, { recursive: true, force: true });
  }
}
main().catch(() => {
  // Do not serialize URL, cookies, child diagnostics or a failed pairing secret.
  console.error(
    JSON.stringify({
      schemaVersion: 1,
      metric: "first-load",
      status: "NOT_VERIFIED",
      samples: [],
      failedPhase: phase,
    }),
  );
  process.exitCode = 1;
});
