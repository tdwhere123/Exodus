import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePerfHooks from "node:perf_hooks";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import { createWindowsJourneyReporter } from "./windows-journey-receipt.mjs";
import { windowsNsisInstallTimeoutMs, windowsNsisResult } from "./windows-nsis-install.mjs";
import {
  attestWindowsLiveBirth,
  attestWindowsProcess,
  finishWindowsBrowserQuit,
  queryWindowsProcessIdentity,
  watchWindowsProcessExit,
  WindowsProcessOwnershipError,
  WindowsProcessQueryError,
} from "./windows-process-identity.mjs";

const [, , sid, expectedCommit, work, systemRoot, mode] = process.argv;
const limit = 45_000;
const bot = {
  id: "windows-journey-bot",
  name: "Windows journey bot",
  conversationId: "windows-main",
};
const selection = { instanceId: "pi", model: "native-fixture/deterministic" };
const answer = "Windows journey reply confirmed.";
const receipt = createWindowsJourneyReporter();
let bootNumber = 0;
let journeyCompleted = false;
let desktopLauncher;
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
  throw Object.assign(new Error("State did not become ready"), { code: "ETIMEDOUT" });
}

const windowsSystemEnvironment = () => ({
  SystemRoot: systemRoot,
  WINDIR: systemRoot,
  ComSpec: NodePath.join(systemRoot, "System32", "cmd.exe"),
  Path: [NodePath.join(systemRoot, "System32"), systemRoot].join(";"),
});

const runTool = (executable, args) =>
  NodeChildProcess.execFileSync(executable, args, {
    encoding: "utf8",
    env: { ...windowsSystemEnvironment(), TEMP: work, TMP: work },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
  }).trim();

const systemTool = (relative, args) => runTool(NodePath.join(systemRoot, relative), args);

function attestUser() {
  receipt.enter("standard-user-token-expected-sid");
  NodeAssert.match(sid, /^S-1-5-21-(?:\d+-){3}\d+$/);
  receipt.enter("standard-user-token-whoami-user");
  const identity = systemTool("System32/whoami.exe", ["/user", "/fo", "csv", "/nh"]);
  receipt.enter("standard-user-token-actual-sid");
  NodeAssert.ok(identity.includes(`"${sid}"`));
  receipt.enter("standard-user-token-whoami-groups");
  const groups = systemTool("System32/whoami.exe", ["/groups", "/fo", "csv", "/nh"]);

  const users = groups.includes('"S-1-5-32-545"');
  const interactive = groups.includes('"S-1-5-4"');
  const medium = groups.includes('"S-1-16-8192"');
  const forbidden = /"S-1-5-32-544"|"S-1-16-(12288|16384|20480)"/.test(groups);
  receipt.emit(
    `WINDOWS_WITNESS_TOKEN_SHAPE users=${users} interactive=${interactive} medium=${medium} forbidden=${forbidden}`,
  );
  receipt.enter("standard-user-token-users-group");
  NodeAssert.ok(users);
  receipt.enter("standard-user-token-interactive-group");
  NodeAssert.ok(interactive);
  receipt.enter("standard-user-token-medium-integrity");
  NodeAssert.ok(medium);
  receipt.enter("standard-user-token-forbidden-group");
  NodeAssert.ok(!forbidden);
}

const processWitness = NodePath.join(import.meta.dirname, "windows-process-witness.exe");
const sameImage = (a, b) => samePath(NodeFS.realpathSync.native(a), NodeFS.realpathSync.native(b));
function processIdentity(pid, inspectOwner = true) {
  return queryWindowsProcessIdentity(pid, inspectOwner, (args) => runTool(processWitness, args));
}

function isProduction(value) {
  try {
    const url = new URL(value);
    return url.protocol === "exodus:" && url.host === "app" && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function verifyRenderer(application, page, browserPid) {
  receipt.enter("windows-production-renderer");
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
        renderer.pid !== browserPid,
    );
    receipt.enter("windows-renderer-os-sandbox");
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

function historyEvidence(database, ask) {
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
  receipt.enter("standard-user-token-platform");
  // oxlint-disable-next-line exodus/no-global-process-runtime -- This runner-only probe must attest the physical platform.
  NodeAssert.equal(NodeOS.platform(), "win32");
  receipt.enter("standard-user-token-platform-arch");
  // oxlint-disable-next-line exodus/no-global-process-runtime -- Protected native Pi is restricted to Windows x64.
  NodeAssert.equal(NodeOS.arch(), "x64");
  receipt.enter("standard-user-token-system-root");
  NodeAssert.match(systemRoot, /^[a-z]:\\Windows$/i);
  NodeAssert.ok(samePath(NodeFS.realpathSync(systemRoot), systemRoot));
  receipt.enter("standard-user-token-work-path");
  NodeAssert.match(work, /^[a-z]:\\exo-[a-f\d]{12}\\work$/i);
  NodeAssert.equal(
    NodePath.parse(work).root.toLowerCase(),
    NodePath.parse(systemRoot).root.toLowerCase(),
  );
  receipt.enter("standard-user-token-work-realpath");
  NodeAssert.ok(samePath(NodeFS.realpathSync(work), work));
  receipt.enter("standard-user-token-product-pin");
  // The workflow verifies this SHA against the checkout and installer receipt.
  // The installed app must also report its matching build commit below.
  NodeAssert.match(expectedCommit, /^[a-f0-9]{40}$/);
  receipt.enter("windows-supervisor-gate");
  NodeAssert.ok(["installed", "probe-zero", "probe-nonzero", "probe-timeout"].includes(mode));
  // Start-Process returns before the parent has cached its original process
  // handle. The ordinary user cannot write the reviewed inputs or release gate.
  const gate = NodePath.join(import.meta.dirname, `supervisor-${mode}.ready`);
  await until(() => NodeFS.existsSync(gate), 15_000);
  attestUser();
  receipt.enter("windows-interactive-session-query");
  const own = processIdentity(process.pid);
  receipt.enter("windows-interactive-session-owner");
  NodeAssert.equal(own?.sid, sid);
  receipt.enter("windows-interactive-session-nonzero");
  NodeAssert.ok(own.session > 0);
  if (mode !== "installed") {
    receipt.enter("windows-supervisor-probe");
    // Deliberate bounded controls exercise the same standard-user token,
    // Windows process handle and redirected logs without invoking NSIS.
    NodeFS.writeSync(1, `WINDOWS_SUPERVISOR_PROBE mode=${mode}\n`);
    receipt.emit(`WINDOWS_WITNESS_SUPERVISOR_PROBE mode=${mode}`);
    if (mode === "probe-timeout") await NodeTimersPromises.setTimeout(60_000);
    process.exit(mode === "probe-zero" ? 0 : mode === "probe-nonzero" ? 17 : 23);
  }

  receipt.enter("windows-fixture-profile");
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

  receipt.enter("windows-fixture-playwright");
  // Playwright uses the verifier process environment for its own cache, home and
  // preload paths, not the env passed later to Electron. Pin both to this profile.
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env);
  const fromInputs = NodeModule.createRequire(import.meta.url);
  const playwrightManifest = NodePath.join(
    import.meta.dirname,
    "node_modules",
    "playwright-core",
    "package.json",
  );
  NodeAssert.ok(
    samePath(
      NodeFS.realpathSync(fromInputs.resolve("playwright-core/package.json")),
      playwrightManifest,
    ),
  );
  const { _electron } = fromInputs("playwright-core");
  NodeAssert.equal(typeof _electron?.launch, "function");
  receipt.enter("windows-fixture-http-module");
  const fixture = await import("./local-model-endpoint.mjs");
  const ask = fixture.installedMainPrompt;
  NodeAssert.equal(typeof fixture.startInstalledMainTools, "function");
  NodeAssert.equal(typeof fixture.verifyInstalledMainTools, "function");
  const verifyToolCard = async (page) => {
    const card = page
      .locator('[data-slot="rich-content-view"]')
      .getByText(fixture.installedMainCardText, { exact: true });
    await card.waitFor({ state: "visible" });
    NodeAssert.equal(await card.count(), 1);
  };
  receipt.enter("windows-fixture-loopback");
  endpoint = await fixture.startInstalledMainTools(answer);
  const modelUrl = new URL(endpoint.baseUrl);
  NodeAssert.ok(modelUrl.protocol === "http:" && modelUrl.hostname === "127.0.0.1");
  NodeAssert.equal(endpoint.requestCount, 0);
  receipt.enter("windows-fixture-config");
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
  receipt.emit("WINDOWS_WITNESS_FIXTURE preflight=ready");

  receipt.enter("windows-nsis-clean-target");
  const install = NodePath.join(work, "installed");
  NodeAssert.ok(!NodeFS.existsSync(install));
  receipt.enter("windows-nsis-per-user-install");
  const installStarted = NodePerfHooks.performance.now();
  const result = NodeChildProcess.spawnSync(
    NodePath.join(import.meta.dirname, "setup.exe"),
    ["/S", `/D=${install}`],
    {
      cwd: work,
      env,
      stdio: "ignore",
      windowsVerbatimArguments: true,
      timeout: windowsNsisInstallTimeoutMs,
    },
  );
  const elapsedMs = Math.round(NodePerfHooks.performance.now() - installStarted);
  receipt.emit(`WINDOWS_WITNESS_NSIS_RESULT ${windowsNsisResult(result)} elapsedMs=${elapsedMs}`);
  NodeAssert.equal(result.error, undefined);
  NodeAssert.equal(result.signal, null);
  NodeAssert.equal(result.status, 0);
  receipt.enter("windows-nsis-installed-executable");
  const executable = NodePath.join(install, "Exodus.exe");
  NodeAssert.ok(
    NodeFS.statSync(executable).isFile() && samePath(NodeFS.realpathSync(executable), executable),
  );
  receipt.enter("windows-nsis-installed-server");
  const resources = NodePath.join(install, "resources");
  const serverArchive = NodePath.join(resources, "server.asar");
  NodeAssert.ok(
    NodeFS.statSync(serverArchive).isFile() &&
      samePath(NodeFS.realpathSync(serverArchive), serverArchive),
  );
  receipt.enter("windows-nsis-native-payload");
  NodeAssert.ok(!NodeFS.existsSync(NodePath.join(resources, "wsl-runtime.tar.gz")));
  NodeAssert.equal(endpoint.requestCount, 0);

  async function boot() {
    receipt.enter("windows-installed-launch", ++bootNumber);
    desktop = await _electron.launch({
      executablePath: executable,
      chromiumSandbox: true,
      cwd: work,
      env,
      timeout: limit,
    });
    // Pinned Playwright 1.64.1 launches Windows Electron with shell:true. The
    // returned ChildProcess is the inbox cmd.exe, not the inspector's Electron.
    receipt.enter("windows-installed-launcher-owner");
    const launcherProcess = desktop.process();
    desktopLauncher = launcherProcess;
    const launcher = attestWindowsProcess(
      "launcher",
      processIdentity(launcherProcess.pid),
      {
        pid: launcherProcess.pid,
        parent: own.pid,
        sid,
        session: own.session,
        path: env.ComSpec,
      },
      sameImage,
    );

    receipt.enter("windows-packaged-identity");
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
    NodeAssert.ok(app.installed && app.native && app.switchesClear);
    NodeAssert.equal(app.platform, "win32");
    NodeAssert.equal(app.arch, "x64");
    receipt.enter("windows-installed-profile");
    // A non-default EXODUS_HOME owns its Electron profile. APPDATA/exodus-release
    // is the product's default-home contract, not the isolated verifier profile.
    NodeAssert.ok(samePath(app.userData, NodePath.join(exodus, "electron-userdata")));
    receipt.enter("windows-installed-revision");
    NodeAssert.equal(app.commit, expectedCommit.slice(0, 12));
    receipt.enter("windows-installed-browser-owner");
    if (!sameImage(app.executable, executable)) {
      throw new WindowsProcessOwnershipError("browser", "reported-image");
    }
    const browser = attestWindowsProcess(
      "browser",
      processIdentity(app.pid),
      {
        pid: app.pid,
        parent: launcher.pid,
        sid,
        session: own.session,
        path: executable,
      },
      sameImage,
    );
    attestWindowsLiveBirth("launcher", launcher, processIdentity(launcher.pid, false));

    receipt.enter("windows-native-owned-host");
    const host = await until(() => {
      if (!NodeFS.existsSync(runtimeRecord) || !NodeFS.existsSync(database)) return undefined;
      let raw;
      try {
        raw = NodeFS.readFileSync(runtimeRecord, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
      receipt.enter("windows-native-host-origin");
      const record = JSON.parse(raw);
      const origin = new URL(record.origin);
      NodeAssert.ok(
        origin.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(origin.hostname),
      );
      NodeAssert.ok(!origin.username && !origin.password && record.pid !== browser.pid);
      receipt.enter("windows-native-host-process");
      const child = processIdentity(record.pid);
      if (!child) {
        receipt.enter("windows-native-owned-host");
        return undefined;
      }
      const owned = attestWindowsProcess(
        "host",
        child,
        {
          pid: record.pid,
          parent: browser.pid,
          sid,
          session: own.session,
          path: executable,
        },
        sameImage,
      );
      attestWindowsLiveBirth("browser", browser, processIdentity(browser.pid, false));
      return owned;
    });
    receipt.enter("windows-installed-window");
    const page = await until(() => desktop.windows().find((win) => isProduction(win.url())));
    page.setDefaultTimeout(limit);
    await verifyRenderer(desktop, page, browser.pid);
    return { page, launcherProcess, browser, host };
  }

  async function quit({ launcherProcess, browser, host }) {
    receipt.enter("windows-normal-browser-watch");
    const watcher = watchWindowsProcessExit(browser, (args) =>
      NodeChildProcess.spawn(processWitness, args, {
        env: { ...windowsSystemEnvironment(), TEMP: work, TMP: work },
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const closeDeadline = new AbortController();
    try {
      NodeAssert.equal(launcherProcess.exitCode, null);
      NodeAssert.equal(launcherProcess.signalCode, null);
      const launcherClosed = NodeEvents.once(launcherProcess, "close", {
        signal: closeDeadline.signal,
      });
      void launcherClosed.catch(() => {});
      await watcher.ready;
      receipt.enter("windows-normal-quit");
      const requested = await Promise.race([
        desktop.evaluate(({ app }) => {
          // Acknowledge the normal quit operation before the inspector closes.
          setImmediate(() => app.quit());
          return true;
        }),
        watcher.exited.then(() => false),
      ]);
      NodeAssert.equal(requested, true);
      receipt.enter("windows-normal-browser-exit");
      await finishWindowsBrowserQuit(watcher.exited, launcherClosed, () => {
        receipt.enter("windows-normal-launcher-exit");
      });
      receipt.enter("windows-owned-host-exit");
      await until(() => processIdentity(host.pid, false)?.started !== host.started, 7_000);
      desktop = undefined;
      desktopLauncher = undefined;
      receipt.enter("windows-normal-quit-complete");
    } finally {
      closeDeadline.abort();
      watcher.stop();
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
  await quit(initial);
  receipt.enter("windows-seed-unbound-main");
  seedNewBot(database);
  const first = await boot();
  receipt.enter("windows-open-first-bot");
  const timeline = await openBot(first.page);
  await verifyRenderer(desktop, first.page, first.browser.pid);
  const composer = first.page.locator(
    '[data-slot="exodus-composer"][data-target-kind="main"]:is([data-thread-status="no_thread"],[data-thread-status="ready"])',
  );
  receipt.enter("windows-first-send-fill");
  await composer.locator('[data-slot="composer-input"]').fill(ask);
  receipt.enter("windows-first-send-click");
  await composer.locator('[data-slot="composer-send-button"]').click();
  receipt.enter("windows-first-user-projection");
  await timeline.getByText(ask, { exact: true }).waitFor();
  receipt.enter("windows-first-reply");
  await timeline.getByText(answer, { exact: true }).waitFor();
  receipt.enter("windows-first-tool-card");
  await verifyToolCard(first.page);
  receipt.enter("windows-first-model-receipt");
  fixture.verifyInstalledMainTools(endpoint, "windows", "x64", exodus);
  const request = endpoint.requests[0];
  NodeAssert.equal(request.body.model, "deterministic");
  NodeAssert.ok(
    request.body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(ask),
    ),
  );
  receipt.enter("windows-first-history-receipt");
  const before = await until(() => historyEvidence(database, ask));
  await quit(first);

  const reopened = await boot();
  receipt.enter("windows-reopen-bot");
  const reopenTimeline = await openBot(reopened.page);
  await verifyRenderer(desktop, reopened.page, reopened.browser.pid);
  receipt.enter("windows-reopen-tool-card");
  await verifyToolCard(reopened.page);
  receipt.enter("windows-persisted-reopen");
  for (const marker of [ask, answer]) {
    const message = reopenTimeline.getByText(marker, { exact: true });
    await message.waitFor();
    NodeAssert.equal(await message.count(), 1);
  }
  NodeAssert.deepEqual(historyEvidence(database, ask), before);
  NodeAssert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
  await quit(reopened);
  journeyCompleted = true;
} catch (error) {
  if (error instanceof WindowsProcessQueryError) {
    receipt.emit(`WINDOWS_WITNESS_QUERY_FAILURE ${error.message}`);
  }
  if (error instanceof WindowsProcessOwnershipError) {
    receipt.emit(`WINDOWS_WITNESS_OWNERSHIP_FAILURE ${error.message}`);
  }
  receipt.fail(error, endpoint?.requestCount ?? 0);
} finally {
  if (desktop) {
    receipt.enter("windows-journey-cleanup");
    const deadline = new AbortController();
    try {
      await Promise.race([
        desktop.close(),
        NodeTimersPromises.setTimeout(3_000, undefined, { signal: deadline.signal }).then(() => {
          throw Object.assign(new Error("Desktop cleanup timed out"), { code: "ETIMEDOUT" });
        }),
      ]);
    } catch (error) {
      receipt.fail(error, endpoint?.requestCount ?? 0);
    } finally {
      deadline.abort();
      // Only the original ChildProcess handle, never a naked PID or a fresh lookup.
      try {
        if (desktopLauncher?.exitCode === null && desktopLauncher.signalCode === null) {
          desktopLauncher.kill();
        }
      } catch (error) {
        receipt.fail(error, endpoint?.requestCount ?? 0);
      }
    }
  }
  receipt.enter("windows-fixture-disposal");
  try {
    await endpoint?.[Symbol.asyncDispose]();
  } catch (error) {
    receipt.fail(error, endpoint?.requestCount ?? 0);
  }
}
if (journeyCompleted && !process.exitCode) {
  receipt.enter("windows-journey-complete");
  receipt.complete(endpoint.requestCount);
}
