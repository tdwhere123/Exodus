import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";

const [, , checkout, installedExecutable] = process.argv;
const limit = 45_000;
const bot = { id: "native-journey-bot", name: "Native journey bot", conversationId: "native-main" };
const selection = { instanceId: "pi", model: "native-fixture/deterministic" };
const ask = "Reply once to the isolated native journey test.";
const answer = "Native journey reply confirmed.";
const disabledSandbox = [
  "no-sandbox",
  "disable-setuid-sandbox",
  "disable-seccomp-filter-sandbox",
  "disable-namespace-sandbox",
  "disable-gpu-sandbox",
];
let stage = "runner-prerequisites";
let profile;
let endpoint;
let desktop;

function processIdentity(pid) {
  try {
    const raw = NodeFS.readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = raw.slice(raw.lastIndexOf(") ") + 2).split(" ");
    return { pid, state: fields[0], parent: Number(fields[1]), start: fields[19] };
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ESRCH") return undefined;
    throw error;
  }
}

function descendant(pid, root) {
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    if (pid === root) return true;
    pid = processIdentity(pid)?.parent ?? 0;
  }
  return false;
}

async function until(predicate, wait = limit) {
  const deadline = Date.now() + wait;
  do {
    const value = predicate();
    if (value) return value;
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < deadline);
  throw new Error("Condition did not become ready");
}

function verifySharedDisplay(runnerTemp) {
  const authority = process.env.XAUTHORITY;
  NodeAssert.match(process.env.DISPLAY ?? "", /^:\d+(?:\.\d+)?$/);
  NodeAssert.ok(authority && NodePath.isAbsolute(authority));
  NodeAssert.equal(NodeFS.realpathSync(authority), authority);
  NodeAssert.match(
    NodePath.relative(runnerTemp, authority),
    /^exodus-native-xvfb\.[\w]+\/authority$/,
  );
  const file = NodeFS.statSync(authority);
  const directory = NodeFS.statSync(NodePath.dirname(authority));
  for (const item of [directory, file]) {
    NodeAssert.equal(item.uid, process.getuid());
    NodeAssert.equal(item.mode & 0o077, 0);
  }
  NodeAssert.ok(directory.isDirectory() && file.isFile() && file.nlink === 1 && file.size > 0);
  return authority;
}

function verifyInstalledExactPath(executable) {
  NodeAssert.match(executable, /^\/opt\/[^/]+\/exodus$/);
  NodeAssert.equal(NodeFS.realpathSync(executable), executable);
  for (const entry of ["/", "/opt", NodePath.dirname(executable), executable]) {
    const stat = NodeFS.statSync(entry);
    NodeAssert.equal(stat.uid, 0);
    NodeAssert.equal(stat.mode & 0o022, 0);
  }
  NodeFS.accessSync(executable, NodeFS.constants.X_OK);
}

async function verifyRenderer(app, page, executable) {
  stage = "renderer-electron-settings";
  const packageState = await app.evaluate(
    ({ app }, switches) => ({
      packaged: app.isPackaged,
      executable: process.execPath,
      weakening: switches.some((key) => app.commandLine.hasSwitch(key)),
    }),
    disabledSandbox,
  );
  NodeAssert.deepEqual(packageState, { packaged: true, executable, weakening: false });
  const window = await app.browserWindow(page);
  const renderer = await window.evaluate((win) => {
    const p = win.webContents.getLastWebPreferences();
    return {
      pid: win.webContents.getOSProcessId(),
      sandbox: p.sandbox === true,
      contextIsolation: p.contextIsolation === true,
      nodeIntegration: p.nodeIntegration === true,
    };
  });
  NodeAssert.ok(renderer.sandbox && renderer.contextIsolation && !renderer.nodeIntegration);
  stage = "renderer-process-identity";
  const main = app.process().pid;
  NodeAssert.ok(Number.isInteger(main) && Number.isInteger(renderer.pid) && main !== renderer.pid);
  const before = processIdentity(renderer.pid);
  NodeAssert.ok(before && descendant(renderer.pid, main));
  const argv = NodeFS.readFileSync(`/proc/${renderer.pid}/cmdline`, "utf8").split("\0");
  NodeAssert.ok(argv.includes("--type=renderer"));
  NodeAssert.ok(
    !disabledSandbox.some((key) =>
      argv.some((arg) => arg === `--${key}` || arg.startsWith(`--${key}=`)),
    ),
  );
  stage = "renderer-kernel-sandbox";
  const status = NodeFS.readFileSync(`/proc/${renderer.pid}/status`, "utf8");
  NodeAssert.match(status, /^NoNewPrivs:\s*1$/m);
  NodeAssert.match(status, /^Seccomp:\s*2$/m);
  NodeAssert.equal(processIdentity(renderer.pid)?.start, before.start);
  console.log("Verified installed Electron renderer settings, Linux seccomp, and NoNewPrivs.");
}

function seedNewBot(database) {
  const db = new NodeSqlite.DatabaseSync(database);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    // Use this revision's real accepted migrations; no copying or altering old schema.
    NodeAssert.equal(db.prepare("SELECT COUNT(*) AS n FROM exodus_bots").get().n, 0);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main,
          default_provider_instance_id, default_model, version, created_at, updated_at)
       VALUES (?, ?, '#73786a', 'active', 1, ?, ?, 1, ?, ?)`,
    ).run(bot.id, bot.name, selection.instanceId, selection.model, now, now);
    db.prepare(
      `INSERT INTO exodus_conversations (conversation_id, kind, bot_id, version, created_at, updated_at)
       VALUES (?, 'main', ?, 1, ?, ?)`,
    ).run(bot.conversationId, bot.id, now, now);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

function historyEvidence(database) {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    const bindings = db
      .prepare(
        `SELECT b.binding_id AS binding, b.thread_id AS thread FROM exodus_current_bindings c
       JOIN exodus_execution_bindings b ON c.binding_id=b.binding_id
       WHERE c.conversation_id=? AND c.bot_id=?`,
      )
      .all(bot.conversationId, bot.id);
    if (bindings.length === 0) return undefined;
    NodeAssert.equal(bindings.length, 1);
    const rows = db
      .prepare(
        `SELECT message_id AS id, role, streaming, json_extract(payload_json, '$.text') AS text
       FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY message_id`,
      )
      .all(bindings[0].thread);
    if (rows.some((row) => row.streaming !== 0) || rows.length < 2) return undefined;
    NodeAssert.equal(rows.length, 2);
    NodeAssert.ok(rows.some((row) => row.role === "user" && row.text === ask));
    NodeAssert.ok(rows.some((row) => row.role === "assistant" && row.text === answer));
    return { binding: { ...bindings[0] }, messages: rows.map((row) => ({ ...row })) };
  } finally {
    db.close();
  }
}

try {
  // oxlint-disable-next-line exodus/no-global-process-runtime -- This runner-only probe must check the actual kernel platform, not an injected product target.
  NodeAssert.equal(NodeOS.platform(), "linux");
  // oxlint-disable-next-line exodus/no-global-process-runtime -- Native package evidence is valid only on the physical runner architecture.
  NodeAssert.equal(NodeOS.arch(), "x64");
  NodeAssert.ok(process.getuid() !== 0 && checkout && installedExecutable);
  const runnerTemp = NodeFS.realpathSync(process.env.RUNNER_TEMP);
  const executable = installedExecutable;
  verifyInstalledExactPath(executable);
  const authority = verifySharedDisplay(runnerTemp);
  const absolute = (name) => NodePath.resolve(checkout, name);
  const { _electron } = NodeModule.createRequire(absolute("apps/web/package.json"))("playwright");
  const fixture = await import(
    NodeURL.pathToFileURL(absolute("apps/server/test/testkit/model/localModelEndpoint.ts")).href
  );
  const temporary = NodeFS.mkdtempSync(NodePath.join(runnerTemp, "exodus-native-journey-"));
  profile = temporary;
  const home = NodePath.join(temporary, "home");
  const exodus = NodePath.join(home, ".exodus");
  const runtime = NodePath.join(temporary, "runtime");
  const agent = NodePath.join(exodus, "pi", "agent");
  const database = NodePath.join(exodus, "userdata", "statev2.sqlite");
  const runtimeRecord = NodePath.join(exodus, "userdata", "server-runtime.json");
  for (const dir of [runtime, agent, NodePath.dirname(database)])
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  endpoint = await fixture.startLocalModelEndpoint({ chunks: [{ text: answer }] });
  NodeFS.writeFileSync(
    NodePath.join(agent, "models.json"),
    JSON.stringify({
      providers: {
        "native-fixture": {
          baseUrl: endpoint.baseUrl,
          api: "openai-completions",
          apiKey: "fixture-only",
          models: [
            {
              id: "deterministic",
              name: "Deterministic native fixture",
              contextWindow: 32_768,
              maxTokens: 4_096,
            },
          ],
        },
      },
    }),
    { mode: 0o600 },
  );
  NodeFS.writeFileSync(
    NodePath.join(exodus, "userdata", "settings.json"),
    JSON.stringify({
      defaultModelSelection: selection,
      providerInstances: Object.fromEntries(
        ["codex", "claudeAgent", "cursor", "grok", "muse", "opencode", "antigravity"].map((id) => [
          id,
          { driver: id, enabled: false },
        ]),
      ),
    }),
    { mode: 0o600 },
  );
  // No inherited provider credentials, user data, desktop helper credentials, or current environment overrides.
  const env = {
    PATH: [NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    HOME: home,
    XDG_CONFIG_HOME: NodePath.join(temporary, "config"),
    XDG_DATA_HOME: NodePath.join(temporary, "data"),
    XDG_RUNTIME_DIR: runtime,
    TMPDIR: temporary,
    LANG: "C.UTF-8",
    DISPLAY: process.env.DISPLAY,
    XAUTHORITY: authority,
    EXODUS_HOME: exodus,
    EXODUS_TELEMETRY_ENABLED: "false",
    EXODUS_DISABLE_AUTO_UPDATE: "true",
    EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  };

  async function boot() {
    stage = "installed-electron-launch";
    desktop = await _electron.launch({
      executablePath: executable,
      chromiumSandbox: true,
      cwd: temporary,
      env,
      timeout: limit,
    });
    stage = "desktop-first-window";
    const page = await desktop.firstWindow({ timeout: limit });
    page.setDefaultTimeout(limit);
    stage = "owned-local-host";
    const host = await until(() => {
      try {
        const current = JSON.parse(NodeFS.readFileSync(runtimeRecord, "utf8"));
        const origin = new URL(current.origin);
        const main = desktop.process().pid;
        return origin.protocol === "http:" &&
          ["127.0.0.1", "[::1]"].includes(origin.hostname) &&
          !origin.username &&
          !origin.password &&
          Number.isSafeInteger(current.pid) &&
          current.pid !== main &&
          descendant(current.pid, main) &&
          NodeFS.existsSync(database)
          ? processIdentity(current.pid)
          : undefined;
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    });
    await verifyRenderer(desktop, page, executable);
    return { page, host };
  }

  async function quit(host) {
    stage = "normal-quit";
    const child = desktop.process();
    const done = NodeEvents.once(child, "exit");
    // Exercise the real Electron quit lifecycle, not a forced shutdown or a renderer close.
    const quitRequested = desktop
      .evaluate(({ app }) => {
        app.quit();
      })
      .catch(() => {});
    const deadline = new AbortController();
    try {
      const [code, signal] = await Promise.race([
        done,
        NodeTimersPromises.setTimeout(12_000, undefined, { signal: deadline.signal }).then(() => {
          throw new Error("Normal app quit timed out");
        }),
      ]);
      NodeAssert.equal(code, 0);
      NodeAssert.equal(signal, null);
      await quitRequested;
      stage = "owned-host-exit";
      await until(() => {
        const after = processIdentity(host.pid);
        return after?.start !== host.start || after?.state === "Z";
      }, 5_000);
      desktop = undefined;
    } finally {
      deadline.abort();
    }
  }

  async function openBot(page) {
    await page
      .locator('[data-relation="contacts-rail"]')
      .getByRole("button", { name: new RegExp(bot.name) })
      .click();
    return page.locator('[data-slot="conversation-timeline-message"]');
  }

  // First normal startup lets each product generate its own database format.
  const initial = await boot();
  await quit(initial.host);
  stage = "seed-unbound-synthetic-bot";
  seedNewBot(database);

  const first = await boot();
  stage = "desktop-first-send";
  const timeline = await openBot(first.page);
  await verifyRenderer(desktop, first.page, executable);
  stage = "desktop-first-send";
  await first.page.locator('[data-slot="composer-input"]').fill(ask);
  await first.page.locator('[data-slot="composer-send-button"]').click();
  await timeline.getByText(ask, { exact: true }).waitFor();
  stage = "desktop-reply-and-persistence";
  await timeline.getByText(answer, { exact: true }).waitFor();
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.equal(endpoint.requests[0].body.model, "deterministic");
  NodeAssert.ok(
    endpoint.requests[0].body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(ask),
    ),
  );
  const before = await until(() => historyEvidence(database));
  await quit(first.host);

  const reopened = await boot();
  stage = "desktop-reopen-history";
  const reopenTimeline = await openBot(reopened.page);
  await verifyRenderer(desktop, reopened.page, executable);
  stage = "desktop-reopen-history";
  for (const marker of [ask, answer]) {
    const message = reopenTimeline.getByText(marker, { exact: true });
    await message.waitFor();
    NodeAssert.equal(await message.count(), 1);
  }
  NodeAssert.deepEqual(historyEvidence(database), before);
  NodeAssert.equal(endpoint.requestCount, 1);
  await quit(reopened.host);
  console.log(
    "PASS: installed sandboxed Electron, first real Main reply, normal quit with owned Host exit, and persisted readback after relaunch.",
  );
} catch {
  console.error(`NOT_VERIFIED stage=${stage} fixtureRequests=${endpoint?.requestCount ?? 0}`);
  process.exitCode = 1;
} finally {
  if (desktop) {
    // Emergency cleanup only after a failed outcome; it is never accepted as normal quit.
    const child = desktop.process();
    const cleanup = desktop.close().catch(() => {});
    await Promise.race([cleanup, NodeTimersPromises.setTimeout(3_000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  await endpoint?.[Symbol.asyncDispose]();
  if (profile) NodeFS.rmSync(profile, { recursive: true, force: true });
}
