import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

const [, , sid, expectedCommit, work, systemRoot] = process.argv;
const limit = 45_000;
const bot = {
  id: "windows-journey-bot",
  name: "Windows journey bot",
  conversationId: "windows-main",
};
const selection = { instanceId: "pi", model: "native-fixture/deterministic" };
const ask = "Reply once to the isolated Windows journey test.";
const answer = "Windows journey reply confirmed.";
let stage = "standard-user-token";
let desktop;
let endpoint;

const samePath = (a, b) => NodePath.resolve(a).toLowerCase() === NodePath.resolve(b).toLowerCase();
async function until(read, wait = limit) {
  const deadline = Date.now() + wait;
  do {
    const value = read();
    if (value) return value;
    await NodeTimersPromises.setTimeout(150);
  } while (Date.now() < deadline);
  throw new Error("State did not become ready");
}

const windowsSystemEnvironment = () => ({
  SystemRoot: systemRoot,
  WINDIR: systemRoot,
  ComSpec: NodePath.join(systemRoot, "System32", "cmd.exe"),
  Path: [NodePath.join(systemRoot, "System32"), systemRoot].join(";"),
});

const systemTool = (relative, args) =>
  NodeChildProcess.execFileSync(NodePath.join(systemRoot, relative), args, {
    encoding: "utf8",
    env: { ...windowsSystemEnvironment(), TEMP: work, TMP: work },
    windowsHide: true,
    timeout: 5_000,
  }).trim();

function attestUser() {
  stage = "standard-user-token-expected-sid";
  NodeAssert.match(sid, /^S-1-5-21-(?:\d+-){3}\d+$/);
  stage = "standard-user-token-whoami-user";
  const identity = systemTool("System32/whoami.exe", ["/user", "/fo", "csv", "/nh"]);
  stage = "standard-user-token-actual-sid";
  NodeAssert.ok(identity.includes(`"${sid}"`));
  stage = "standard-user-token-whoami-groups";
  const groups = systemTool("System32/whoami.exe", ["/groups", "/fo", "csv", "/nh"]);

  const users = groups.includes('"S-1-5-32-545"');
  const interactive = groups.includes('"S-1-5-4"');
  const medium = groups.includes('"S-1-16-8192"');
  const forbidden = /"S-1-5-32-544"|"S-1-16-(12288|16384|20480)"/.test(groups);
  console.error(
    `WINDOWS_WITNESS_TOKEN_SHAPE users=${users} interactive=${interactive} medium=${medium} forbidden=${forbidden}`,
  );
  stage = "standard-user-token-users-group";
  NodeAssert.ok(users);
  stage = "standard-user-token-interactive-group";
  NodeAssert.ok(interactive);
  stage = "standard-user-token-medium-integrity";
  NodeAssert.ok(medium);
  stage = "standard-user-token-forbidden-group";
  NodeAssert.ok(!forbidden);
}

function processIdentity(pid, inspectOwner = true) {
  NodeAssert.ok(Number.isSafeInteger(pid) && pid > 0);
  const json = systemTool("System32/WindowsPowerShell/v1.0/powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    // The only interpolation is a checked numeric PID. Do not return command lines.
    `$ErrorActionPreference='Stop'; $p=Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { $owner=${inspectOwner ? "Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid" : "$null"}; @{pid=$p.ProcessId;parent=$p.ParentProcessId;session=$p.SessionId;started=$p.CreationDate.ToUniversalTime().Ticks.ToString();path=$p.ExecutablePath;sid=$owner.Sid} | ConvertTo-Json -Compress }`,
  ]);
  return json ? JSON.parse(json) : undefined;
}

function isProduction(value) {
  try {
    const url = new URL(value);
    return url.protocol === "exodus:" && url.host === "app" && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function verifyRenderer(application, page) {
  stage = "windows-production-renderer";
  const requireOwnedPage = () => {
    NodeAssert.ok(!page.isClosed() && application.windows().includes(page));
  };
  requireOwnedPage();
  await page.waitForLoadState("domcontentloaded");
  const expectedUrl = page.url();
  NodeAssert.ok(isProduction(expectedUrl));

  // Playwright Page.evaluate runs in the renderer and has no Electron BrowserWindow.
  const window = await application.browserWindow(page);
  try {
    const read = () =>
      window.evaluate((win) => {
        const web = win.webContents;
        const p = web.getLastWebPreferences();
        return {
          url: web.getURL(),
          pid: web.getOSProcessId(),
          crashed: web.isCrashed(),
          isolated:
            p.sandbox === true &&
            p.contextIsolation === true &&
            !p.nodeIntegration &&
            !p.nodeIntegrationInSubFrames,
        };
      });
    const renderer = await read();
    NodeAssert.equal(renderer.url, expectedUrl);
    NodeAssert.ok(
      renderer.isolated &&
        !renderer.crashed &&
        Number.isSafeInteger(renderer.pid) &&
        renderer.pid > 0 &&
        renderer.pid !== application.process().pid,
    );
    stage = "windows-renderer-os-sandbox";
    const metrics = () =>
      application.evaluate(
        ({ app }, pid) => app.getAppMetrics().filter((item) => item.pid === pid),
        renderer.pid,
      );
    const requireSandboxedTab = (entries) => {
      NodeAssert.equal(entries.length, 1);
      const [entry] = entries;
      NodeAssert.ok(entry.type === "Tab" && entry.sandboxed === true);
      NodeAssert.ok(["low", "untrusted"].includes(entry.integrityLevel));
      NodeAssert.ok(Number.isFinite(entry.creationTime) && entry.creationTime > 0);
      return entry;
    };
    const first = requireSandboxedTab(await metrics());
    NodeAssert.deepEqual(await read(), renderer);
    const last = requireSandboxedTab(await metrics());
    NodeAssert.equal(last.creationTime, first.creationTime);
    requireOwnedPage();
    NodeAssert.equal(page.url(), expectedUrl);
  } finally {
    await window.dispose();
  }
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
       FROM exodus_messages WHERE thread_id=? ORDER BY message_id`,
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
  stage = "standard-user-token-platform";
  // oxlint-disable-next-line exodus/no-global-process-runtime -- This runner-only probe must attest the physical platform.
  NodeAssert.equal(NodeOS.platform(), "win32");
  stage = "standard-user-token-platform-arch";
  // oxlint-disable-next-line exodus/no-global-process-runtime -- Protected native Pi is restricted to Windows x64.
  NodeAssert.equal(NodeOS.arch(), "x64");
  stage = "standard-user-token-system-root";
  NodeAssert.match(systemRoot, /^[a-z]:\\Windows$/i);
  NodeAssert.ok(samePath(NodeFS.realpathSync(systemRoot), systemRoot));
  stage = "standard-user-token-work-path";
  NodeAssert.match(work, /^[a-z]:\\exo-[a-f\d]{12}\\work$/i);
  NodeAssert.equal(
    NodePath.parse(work).root.toLowerCase(),
    NodePath.parse(systemRoot).root.toLowerCase(),
  );
  stage = "standard-user-token-work-realpath";
  NodeAssert.ok(samePath(NodeFS.realpathSync(work), work));
  stage = "standard-user-token-product-pin";
  // The workflow verifies this SHA against the checkout and installer receipt.
  // The installed app must also report its matching build commit below.
  NodeAssert.match(expectedCommit, /^[a-f0-9]{40}$/);
  attestUser();
  stage = "windows-interactive-session-query";
  const own = processIdentity(process.pid);
  stage = "windows-interactive-session-owner";
  NodeAssert.equal(own?.sid, sid);
  stage = "windows-interactive-session-nonzero";
  NodeAssert.ok(own.session > 0);

  const profile = NodePath.join(work, "profile");
  const path = (name) => NodePath.join(profile, name);
  const appData = path("roaming");
  const exodus = path("exodus");
  const agent = NodePath.join(exodus, "pi", "agent");
  const userData = NodePath.join(exodus, "userdata");
  const database = NodePath.join(userData, "statev2.sqlite");
  const runtimeRecord = NodePath.join(userData, "server-runtime.json");
  for (const dir of [path("home"), appData, path("local"), path("temp"), agent, userData]) {
    NodeFS.mkdirSync(dir, { recursive: true });
  }
  // Do not inherit hosted-runner credentials, proxy, updater, Node, or provider settings.
  const env = {
    ...windowsSystemEnvironment(),
    HOME: path("home"),
    USERPROFILE: path("home"),
    APPDATA: appData,
    LOCALAPPDATA: path("local"),
    TMP: path("temp"),
    TEMP: path("temp"),
    EXODUS_HOME: exodus,
    EXODUS_TELEMETRY_ENABLED: "false",
    EXODUS_DISABLE_AUTO_UPDATE: "true",
    EXODUS_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
  };

  stage = "windows-nsis-per-user-install";
  const install = NodePath.join(work, "installed");
  NodeAssert.ok(!NodeFS.existsSync(install));
  const result = NodeChildProcess.spawnSync(
    NodePath.join(import.meta.dirname, "setup.exe"),
    ["/S", `/D=${install}`],
    {
      cwd: work,
      env,
      stdio: "ignore",
      windowsVerbatimArguments: true,
      timeout: 75_000,
    },
  );
  NodeAssert.equal(result.status, 0);
  const executable = NodePath.join(install, "Exodus.exe");
  NodeAssert.ok(
    NodeFS.statSync(executable).isFile() && samePath(NodeFS.realpathSync(executable), executable),
  );
  const resources = NodePath.join(install, "resources");
  NodeAssert.ok(NodeFS.statSync(NodePath.join(resources, "server.asar")).isFile());
  NodeAssert.ok(!NodeFS.existsSync(NodePath.join(resources, "wsl-runtime.tar.gz")));

  stage = "windows-synthetic-fixture";
  const { _electron } = NodeModule.createRequire(import.meta.url)("playwright-core");
  const fixture = await import("./local-model-endpoint.mjs");
  endpoint = await fixture.startInstalledMainTools(answer);
  const modelUrl = new URL(endpoint.baseUrl);
  NodeAssert.ok(modelUrl.protocol === "http:" && modelUrl.hostname === "127.0.0.1");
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
              name: "Deterministic fixture",
              contextWindow: 32768,
              maxTokens: 4096,
            },
          ],
        },
      },
    }),
  );
  NodeFS.writeFileSync(
    NodePath.join(userData, "settings.json"),
    JSON.stringify({ defaultModelSelection: selection }),
  );
  NodeFS.writeFileSync(
    NodePath.join(userData, "desktop-settings.json"),
    JSON.stringify({ windowsBackendMode: "windows" }),
  );

  async function boot() {
    stage = "windows-installed-launch";
    desktop = await _electron.launch({
      executablePath: executable,
      chromiumSandbox: true,
      cwd: work,
      env,
      timeout: limit,
    });
    stage = "windows-packaged-identity";
    const app = await desktop.evaluate(async ({ app }) => {
      await app.whenReady();
      const fs = process.getBuiltinModule("node:fs");
      const os = process.getBuiltinModule("node:os");
      const path = process.getBuiltinModule("node:path");
      const metadata = JSON.parse(
        fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"),
      );
      const disabled = [
        "no-sandbox",
        "disable-setuid-sandbox",
        "disable-seccomp-filter-sandbox",
        "disable-namespace-sandbox",
        "disable-gpu-sandbox",
      ];
      return {
        pid: process.pid,
        executable: process.execPath,
        installed: app.isPackaged,
        native: metadata.exodusWindowsWslBundled === false,
        commit: metadata.exodusCommitHash,
        userData: app.getPath("userData"),
        platform: os.platform(),
        arch: os.arch(),
        switchesClear: disabled.every((name) => !app.commandLine.hasSwitch(name)),
      };
    });
    NodeAssert.ok(
      app.installed &&
        app.native &&
        app.platform === "win32" &&
        app.arch === "x64" &&
        app.switchesClear,
    );
    NodeAssert.equal(app.pid, desktop.process().pid);
    NodeAssert.ok(
      samePath(app.executable, executable) &&
        samePath(app.userData, NodePath.join(appData, "exodus-release")),
    );
    NodeAssert.equal(app.commit, expectedCommit.slice(0, 12));
    const browser = processIdentity(app.pid);
    NodeAssert.ok(
      browser?.sid === sid && browser.parent === own.pid && browser.session === own.session,
    );

    stage = "windows-native-owned-host";
    const host = await until(() => {
      if (!NodeFS.existsSync(runtimeRecord) || !NodeFS.existsSync(database)) return undefined;
      const record = JSON.parse(NodeFS.readFileSync(runtimeRecord, "utf8"));
      const origin = new URL(record.origin);
      NodeAssert.ok(
        origin.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(origin.hostname),
      );
      NodeAssert.ok(!origin.username && !origin.password && record.pid !== app.pid);
      const child = processIdentity(record.pid);
      if (!child) return undefined;
      NodeAssert.ok(
        child.parent === app.pid &&
          child.sid === sid &&
          child.session === own.session &&
          samePath(child.path, executable),
      );
      return child;
    });
    stage = "windows-installed-window";
    const page = await until(() => desktop.windows().find((win) => isProduction(win.url())));
    page.setDefaultTimeout(limit);
    await verifyRenderer(desktop, page);
    return { page, host };
  }

  async function quit(host) {
    stage = "windows-normal-quit";
    const exit = NodeEvents.once(desktop.process(), "exit");
    const request = desktop.evaluate(({ app }) => app.quit()).catch(() => {});
    const deadline = new AbortController();
    try {
      const [code, signal] = await Promise.race([
        exit,
        NodeTimersPromises.setTimeout(15_000, undefined, { signal: deadline.signal }).then(() => {
          throw new Error("Normal app quit timed out");
        }),
      ]);
      NodeAssert.equal(code, 0);
      NodeAssert.equal(signal, null);
      await request;
      stage = "windows-owned-host-exit";
      await until(() => processIdentity(host.pid, false)?.started !== host.started, 7_000);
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

  const initial = await boot();
  await quit(initial.host);
  stage = "windows-seed-unbound-main";
  seedNewBot(database);
  const first = await boot();
  stage = "windows-open-first-bot";
  const timeline = await openBot(first.page);
  await verifyRenderer(desktop, first.page);
  const composer = first.page.locator(
    '[data-slot="exodus-composer"][data-target-kind="main"]:is([data-thread-status="no_thread"],[data-thread-status="ready"])',
  );
  stage = "windows-first-send-fill";
  await composer.locator('[data-slot="composer-input"]').fill(ask);
  stage = "windows-first-send-click";
  await composer.locator('[data-slot="composer-send-button"]').click();
  stage = "windows-first-user-projection";
  await timeline.getByText(ask, { exact: true }).waitFor();
  stage = "windows-first-reply";
  await timeline.getByText(answer, { exact: true }).waitFor();
  stage = "windows-first-tool-card";
  const firstCard = first.page
    .locator('[data-slot="rich-content-view"]')
    .getByText(fixture.installedMainCardText, { exact: true });
  await firstCard.waitFor({ state: "visible" });
  NodeAssert.equal(await firstCard.count(), 1);
  stage = "windows-first-main-tools";
  NodeAssert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
  const request = endpoint.requests[0];
  NodeAssert.equal(request.body.model, "deterministic");
  NodeAssert.ok(
    request.body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(ask),
    ),
  );
  fixture.verifyInstalledMainTools(endpoint, "windows", "x64");
  const before = await until(() => historyEvidence(database));
  await quit(first.host);

  const reopened = await boot();
  stage = "windows-reopen-bot";
  const reopenTimeline = await openBot(reopened.page);
  await verifyRenderer(desktop, reopened.page);
  stage = "windows-persisted-reopen";
  for (const marker of [ask, answer]) {
    const message = reopenTimeline.getByText(marker, { exact: true });
    await message.waitFor();
    NodeAssert.equal(await message.count(), 1);
  }
  stage = "windows-reopen-tool-card";
  const reopenCard = reopened.page
    .locator('[data-slot="rich-content-view"]')
    .getByText(fixture.installedMainCardText, { exact: true });
  await reopenCard.waitFor({ state: "visible" });
  NodeAssert.equal(await reopenCard.count(), 1);
  stage = "windows-persisted-reopen";
  NodeAssert.deepEqual(historyEvidence(database), before);
  NodeAssert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
  await quit(reopened.host);
  console.log(
    "PASS: Standard-user NSIS install, OS-sandboxed Windows renderer, restricted Pi first send, native Host quit and persisted reopen.",
  );
} catch {
  console.error(`NOT_VERIFIED stage=${stage} fixtureRequests=${endpoint?.requestCount ?? 0}`);
  process.exitCode = 1;
} finally {
  if (desktop) {
    const child = desktop.process();
    await Promise.race([
      desktop.close().catch(() => {}),
      NodeTimersPromises.setTimeout(3_000, undefined, { ref: false }),
    ]);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  await endpoint?.[Symbol.asyncDispose]();
}
