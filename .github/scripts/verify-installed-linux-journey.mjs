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
const mainComposer = '[data-slot="exodus-composer"][data-target-kind="main"]';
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
let sendWitness;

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

function isInstalledApplicationUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "exodus:" && url.host === "app" && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function verifyRenderer(app, page, executable) {
  stage = "renderer-loaded-application";
  NodeAssert.ok(isInstalledApplicationUrl(page.url()));
  await page.waitForLoadState("domcontentloaded", { timeout: limit });
  stage = "renderer-electron-settings";
  const packageState = await app.evaluate(
    ({ app }, switches) => {
      const os = process.getBuiltinModule("node:os");
      return {
        packaged: app.isPackaged,
        executable: process.execPath,
        platform: os.platform(),
        arch: os.arch(),
        weakening: switches.some((key) => app.commandLine.hasSwitch(key)),
      };
    },
    disabledSandbox,
  );
  NodeAssert.deepEqual(packageState, {
    packaged: true,
    executable,
    platform: "linux",
    arch: "x64",
    weakening: false,
  });
  stage = "renderer-window-coordinate";
  const window = await app.browserWindow(page);
  stage = "renderer-browser-pid-query";
  const renderer = await window.evaluate((win, url) => {
    const p = win.webContents.getLastWebPreferences();
    return {
      pid: win.webContents.getOSProcessId(),
      loadedApplication: win.webContents.getURL() === url && !win.webContents.isCrashed(),
      sandbox: p.sandbox === true,
      contextIsolation: p.contextIsolation === true,
      nodeIntegration: p.nodeIntegration === true,
    };
  }, page.url());
  stage = "renderer-window-sandbox-settings";
  NodeAssert.ok(renderer.loadedApplication);
  NodeAssert.ok(renderer.sandbox && renderer.contextIsolation && !renderer.nodeIntegration);
  const evidence = {};
  try {
    stage = "renderer-os-pid";
    const main = app.process().pid;
    evidence.mainPidValid = Number.isSafeInteger(main) && main > 1;
    evidence.rendererPidValid = Number.isSafeInteger(renderer.pid) && renderer.pid > 1;
    evidence.distinctFromMain = main !== renderer.pid;
    NodeAssert.ok(evidence.mainPidValid && evidence.rendererPidValid && evidence.distinctFromMain);

    stage = "renderer-electron-role";
    // Electron registers each RenderProcessReady handle as a renderer; getAppMetrics
    // exposes that OS PID as a Tab. Linux zygote can rewrite /proc/cmdline into a
    // single title, so argv is not authoritative for the process role.
    const role = await app.evaluate(({ app }, pid) => {
      const matches = app.getAppMetrics().filter((metric) => metric.pid === pid);
      return { count: Math.min(matches.length, 2), tab: matches[0]?.type === "Tab" };
    }, renderer.pid);
    evidence.electronRole = role;
    NodeAssert.deepEqual(role, { count: 1, tab: true });

    // Read only the BrowserWindow's own PID; keep all values except bounded booleans/enums
    // local. Reading all three under a stable, attested PID helps diagnose an early failure.
    const proc = (name) => {
      try {
        return {
          disposition: "readable",
          value: NodeFS.readFileSync(`/proc/${renderer.pid}/${name}`, "utf8"),
        };
      } catch (error) {
        const code = error?.code;
        return {
          disposition:
            code === "ENOENT" || code === "ESRCH"
              ? "missing"
              : code === "EACCES" || code === "EPERM"
                ? "permission_denied"
                : "other_error",
          value: "",
        };
      }
    };
    stage = "renderer-proc-stat";
    const stat = proc("stat");
    const argvRead = proc("cmdline");
    const status = proc("status");
    evidence.proc = {
      stat: stat.disposition,
      cmdline: argvRead.disposition,
      status: status.disposition,
    };
    const argv = argvRead.value.split("\0").filter(Boolean);
    evidence.argvCount = Math.min(argv.length, 128);
    evidence.singleProcessTitle = argv.length === 1 && /\s/.test(argv[0]);
    // Keep explicit flag rejection for both genuine argv and a flattened process title.
    const flagTokens = evidence.singleProcessTitle ? argv[0].split(/\s+/) : argv;
    evidence.disabledFlags = disabledSandbox.filter((key) =>
      flagTokens.some((arg) => arg === `--${key}` || arg.startsWith(`--${key}=`)),
    );
    evidence.namespacePidCount = Math.min(
      status.value
        .match(/^NSpid:[ \t]*([\d \t]+)$/m)?.[1]
        .trim()
        .split(/[ \t]+/).length ?? 0,
      16,
    );
    evidence.noNewPrivs = /^NoNewPrivs:\s*1$/m.test(status.value);
    evidence.seccompFilter = /^Seccomp:\s*2$/m.test(status.value);

    NodeAssert.equal(stat.disposition, "readable");
    const before = processIdentity(renderer.pid);
    evidence.statValid = before !== undefined && /^\d+$/.test(before.start ?? "");
    NodeAssert.ok(evidence.statValid);

    stage = "renderer-ancestry";
    try {
      evidence.ancestry = descendant(renderer.pid, main) ? "confirmed" : "not_confirmed";
    } catch (error) {
      evidence.ancestry =
        error?.code === "EACCES" || error?.code === "EPERM" ? "permission_denied" : "other_error";
      throw error;
    }
    NodeAssert.equal(evidence.ancestry, "confirmed");

    stage = "renderer-proc-argv";
    NodeAssert.equal(argvRead.disposition, "readable");
    NodeAssert.ok(argv.length > 0);
    stage = "renderer-argv-sandbox-flags";
    NodeAssert.equal(evidence.disabledFlags.length, 0);

    stage = "renderer-proc-status";
    NodeAssert.equal(status.disposition, "readable");
    stage = "renderer-kernel-no-new-privileges";
    NodeAssert.ok(evidence.noNewPrivs);
    stage = "renderer-kernel-seccomp";
    NodeAssert.ok(evidence.seccompFilter);
    stage = "renderer-process-stable";
    evidence.sameProcess = processIdentity(renderer.pid)?.start === before.start;
    NodeAssert.ok(evidence.sameProcess);
    const sameWindowPid = await window.evaluate(
      (win, pid) => win.webContents.getOSProcessId() === pid,
      renderer.pid,
    );
    NodeAssert.ok(sameWindowPid);
  } catch (error) {
    console.error("Renderer witness:", JSON.stringify(evidence));
    throw error;
  }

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

const knownErrors = new Set([
  "configuration_unavailable",
  "internal_fault",
  "permission_denied",
  "request_conflict",
  "target_invalidated",
  "unknown_outcome",
  "version_conflict",
  "EnvironmentAuthorizationError",
  "EnvironmentRpcUnavailableError",
]);
const readinessReasons = new Set([
  "effort_unavailable",
  "model_unavailable",
  "provider_unavailable",
  "unconfigured",
]);

function safeError(error) {
  const tag = knownErrors.has(error?._tag) ? error._tag : "other";
  const reason =
    error?.detail?._tag === "model_readiness" && readinessReasons.has(error.detail.reason)
      ? error.detail.reason
      : undefined;
  return reason === undefined ? { tag } : { tag, reason };
}

function packets(frame) {
  if (typeof frame !== "string" || frame.length > 262_144) return [];
  try {
    const decoded = JSON.parse(frame);
    return Array.isArray(decoded) ? decoded : [decoded];
  } catch {
    return [];
  }
}

async function observeMainSend(page, origin) {
  const evidence = { observer: "attached", frames: 0, requests: 0, version: "unseen", exits: [] };
  // CDP observes WebSocket frames from this isolated renderer, including sockets whose
  // "created" event predates attachment. Match only the exact disposable Bot and prompt;
  // for new sockets also reject any origin other than the already-proved owned local Host.
  const owned = new URL(origin);
  owned.protocol = "ws:";
  const foreign = new Set();
  const pending = new Map();
  try {
    const cdp = await page.context().newCDPSession(page);
    cdp.on("Network.webSocketCreated", ({ requestId, url }) => {
      try {
        const target = new URL(url);
        if (target.origin === owned.origin && target.pathname === "/ws") return;
      } catch {
        // Invalid or unavailable origins can't be authorized.
      }
      foreign.add(requestId);
    });
    cdp.on("Network.webSocketFrameSent", ({ requestId: socketId, response }) => {
      if (foreign.has(socketId) || response?.opcode !== 1) return;
      evidence.frames = Math.min(99, evidence.frames + 1);
      for (const packet of packets(response.payloadData)) {
        if (packet?._tag !== "Request" || packet.tag !== "exodus.command.dispatch") continue;
        const envelope = packet.payload;
        if (
          envelope?.command !== "main.send" ||
          envelope.payload?.botId !== bot.id ||
          envelope.payload?.text !== ask ||
          !["number", "string"].includes(typeof packet.id)
        ) {
          continue;
        }
        evidence.requests = Math.min(9, evidence.requests + 1);
        evidence.version =
          envelope.expectedVersion === null
            ? "null"
            : Number.isInteger(envelope.expectedVersion)
              ? "integer"
              : "missing_or_other";
        if (pending.size < 4) pending.set(socketId + ":" + String(packet.id), true);
      }
    });
    cdp.on("Network.webSocketFrameReceived", ({ requestId: socketId, response }) => {
      if (foreign.has(socketId) || response?.opcode !== 1) return;
      for (const packet of packets(response.payloadData)) {
        if (
          packet?._tag !== "Exit" ||
          !pending.delete(socketId + ":" + String(packet.requestId)) ||
          evidence.exits.length >= 4
        )
          continue;
        const exit = packet.exit;
        if (exit?._tag === "Success" && exit.value?.command === "main.send") {
          const outcome = exit.value.outcome;
          evidence.exits.push(
            outcome?.kind === "error"
              ? { kind: "command_error", ...safeError(outcome.error) }
              : { kind: outcome?.kind === "success" ? "accepted" : "unexpected_response" },
          );
        } else if (exit?._tag === "Failure" && Array.isArray(exit.cause)) {
          evidence.exits.push({
            kind: "rpc_failure",
            cause: exit.cause.slice(0, 4).map((entry) =>
              entry?._tag === "Fail"
                ? { kind: "failure", ...safeError(entry.error) }
                : {
                    kind:
                      entry?._tag === "Die"
                        ? "defect"
                        : entry?._tag === "Interrupt"
                          ? "interrupted"
                          : "other",
                  },
            ),
          });
        } else evidence.exits.push({ kind: "unexpected_response" });
      }
    });
    await cdp.send("Network.enable");
  } catch {
    evidence.observer = "unavailable";
  }
  return evidence;
}

function readFirstSendLedger(database) {
  const db = new NodeSqlite.DatabaseSync(database, { readOnly: true });
  try {
    let receipts;
    try {
      receipts = db
        .prepare(
          `SELECT json_extract(outcome_json, '$.kind') AS kind,
           json_extract(outcome_json, '$.error._tag') AS tag,
           json_extract(outcome_json, '$.error.detail._tag') AS detail,
           json_extract(outcome_json, '$.error.detail.reason') AS reason
         FROM exodus_command_receipts WHERE command='main.send' ORDER BY created_at LIMIT 4`,
        )
        .all()
        .map(({ kind, tag, detail, reason }) =>
          kind === "success"
            ? { kind }
            : kind === "error"
              ? { kind, ...safeError({ _tag: tag, detail: { _tag: detail, reason } }) }
              : { kind: "other" },
        );
    } catch {
      receipts = { unavailable: true };
    }
    return {
      receipts,
      currentBindings: db
        .prepare(
          "SELECT COUNT(*) AS n FROM exodus_current_bindings WHERE conversation_id=? AND bot_id=?",
        )
        .get(bot.conversationId, bot.id).n,
      executionBindings: db
        .prepare(
          "SELECT COUNT(*) AS n FROM exodus_execution_bindings WHERE conversation_id=? AND bot_id=?",
        )
        .get(bot.conversationId, bot.id).n,
      projectedUserRows: db
        .prepare(
          `SELECT COUNT(*) AS n FROM exodus_messages m
           WHERE m.role='user' AND EXISTS (
             SELECT 1 FROM exodus_execution_bindings b
             WHERE b.thread_id=m.thread_id AND b.conversation_id=? AND b.bot_id=?
           )`,
        )
        .get(bot.conversationId, bot.id).n,
    };
  } finally {
    db.close();
  }
}

const knownUiErrorText = {
  "Could not save recovery state in browser storage. Your message was not sent.":
    "storage_write_failed",
  "Loading conversation state…": "thread_loading",
  "Conversation state unavailable. Try again after reconnecting.": "thread_unavailable",
  "This effort is not supported for this model in the current workspace.": "effort_unavailable",
  "This model is not ready: the model is unavailable.": "model_unavailable",
  "This model is not ready: the provider is unavailable.": "provider_unavailable",
  "This model is not ready: no model is configured.": "unconfigured",
  "Could not prepare a workspace for this conversation.": "configuration_unavailable",
  "Not sent. Draft preserved.": "generic_rejection",
};

async function reportFirstSendWitness({ page, database, rpc }) {
  let ledger;
  try {
    ledger = readFirstSendLedger(database);
  } catch {
    ledger = { unavailable: true };
  }
  const uiRead = page
    .evaluate(
      ({ selector, prompt, knownUiErrorText }) => {
        const onscreen = (element) =>
          element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
        const composers = [...document.querySelectorAll(selector)].filter(onscreen);
        const composer = composers.length === 1 ? composers[0] : undefined;
        const editor = composer?.querySelector('[data-slot="composer-input"]');
        const button = composer?.querySelector('[data-slot="composer-send-button"]');
        const box = button?.getBoundingClientRect();
        const center =
          box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const thread = composer?.getAttribute("data-thread-status");
        const marker = composer?.querySelector('[data-slot="composer-send-status"]');
        const send = marker?.getAttribute("data-status");
        const text = marker?.textContent?.trim() ?? "";
        return {
          visibleMainComposers: composers.length,
          thread: ["unbound", "no_thread", "loading", "error", "ready"].includes(thread)
            ? thread
            : "absent_or_other",
          send: ["sending", "queued", "error", "unknown"].includes(send) ? send : "absent_or_other",
          sendReason:
            send === "error" && Object.hasOwn(knownUiErrorText, text)
              ? knownUiErrorText[text]
              : "absent_or_other",
          documentVisible: document.visibilityState === "visible",
          editorVisible: editor ? onscreen(editor) : false,
          editorDisabled: editor
            ? editor.matches(":disabled,[readonly],[aria-disabled=true]")
            : false,
          draft:
            editor instanceof HTMLTextAreaElement
              ? editor.value === prompt
                ? "expected"
                : editor.value === ""
                  ? "empty"
                  : "other"
              : "absent",
          buttonVisible: button ? onscreen(button) : false,
          buttonDisabled: button ? button.matches(":disabled,[aria-disabled=true]") : false,
          buttonOwnsCenter: Boolean(center && button?.contains(center)),
        };
      },
      { selector: mainComposer, prompt: ask, knownUiErrorText },
    )
    .catch(() => ({ unavailable: true }));
  const ui = await Promise.race([
    uiRead,
    NodeTimersPromises.setTimeout(2_000, { unavailable: true }, { ref: false }),
  ]);
  console.error("First send witness:", JSON.stringify({ ui, ledger, rpc }));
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
    NodeURL.pathToFileURL(absolute("apps/server/test/testkit/model/installedMainTools.ts")).href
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
  endpoint = await fixture.startInstalledMainTools(answer);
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
    // A packaged startup can briefly expose a data: connecting splash.
    const page = await until(() =>
      desktop.windows().find((window) => isInstalledApplicationUrl(window.url())),
    );
    page.setDefaultTimeout(limit);
    stage = "owned-local-host";
    const owned = await until(() => {
      try {
        const current = JSON.parse(NodeFS.readFileSync(runtimeRecord, "utf8"));
        const origin = new URL(current.origin);
        const main = desktop.process().pid;
        const hosted =
          origin.protocol === "http:" &&
          ["127.0.0.1", "[::1]"].includes(origin.hostname) &&
          !origin.username &&
          !origin.password &&
          Number.isSafeInteger(current.pid) &&
          current.pid !== main &&
          descendant(current.pid, main) &&
          NodeFS.existsSync(database);
        const host = hosted ? processIdentity(current.pid) : undefined;
        return host === undefined ? undefined : { host, origin: origin.origin };
      } catch (error) {
        if (error?.code === "ENOENT") return undefined;
        throw error;
      }
    });
    await verifyRenderer(desktop, page, executable);
    return { page, host: owned.host, origin: owned.origin };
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
  // Do not reload or prewarm the cold document to attach diagnostics.
  stage = "desktop-open-first-bot";
  const timeline = await openBot(first.page);
  await verifyRenderer(desktop, first.page, executable);
  const rpc = await observeMainSend(first.page, first.origin);
  sendWitness = { page: first.page, database, rpc };

  // Both revisions expose no_thread as a valid state for a fresh Main conversation.
  // Do not require a pre-existing binding or resolve an unavailable model by selecting a fallback.
  stage = "desktop-first-send-composer-ready";
  await first.page
    .locator(`${mainComposer}:is([data-thread-status="no_thread"],[data-thread-status="ready"])`)
    .waitFor({ state: "visible" });
  const composer = first.page.locator(mainComposer);
  stage = "desktop-first-send-fill";
  await composer.locator('[data-slot="composer-input"]').fill(ask);
  stage = "desktop-first-send-click";
  // Native actionability waits for an enabled, unobstructed, stable button.
  await composer.locator('[data-slot="composer-send-button"]').click();
  stage = "desktop-first-send-user-projection";
  await timeline.getByText(ask, { exact: true }).waitFor();
  stage = "desktop-reply-and-persistence";
  await timeline.getByText(answer, { exact: true }).waitFor();
  stage = "desktop-first-tool-card";
  const firstCard = first.page
    .locator('[data-slot="rich-content-view"]')
    .getByText(fixture.installedMainCardText, { exact: true });
  await firstCard.waitFor({ state: "visible" });
  NodeAssert.equal(await firstCard.count(), 1);
  stage = "desktop-first-main-tools";
  NodeAssert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
  NodeAssert.equal(endpoint.requests[0].body.model, "deterministic");
  NodeAssert.ok(
    endpoint.requests[0].body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(ask),
    ),
  );
  fixture.verifyInstalledMainTools(endpoint, "linux", "x64");
  stage = "desktop-reply-and-persistence";
  const before = await until(() => historyEvidence(database));
  console.log("First send RPC calibration:", JSON.stringify(rpc));
  sendWitness = undefined;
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
  stage = "desktop-reopen-tool-card";
  const reopenCard = reopened.page
    .locator('[data-slot="rich-content-view"]')
    .getByText(fixture.installedMainCardText, { exact: true });
  await reopenCard.waitFor({ state: "visible" });
  NodeAssert.equal(await reopenCard.count(), 1);
  stage = "desktop-reopen-history";
  NodeAssert.deepEqual(historyEvidence(database), before);
  NodeAssert.equal(endpoint.requestCount, fixture.installedMainRequestCount);
  await quit(reopened.host);
  console.log(
    "PASS: installed sandboxed Electron, first real Main reply, normal quit with owned Host exit, and persisted readback after relaunch.",
  );
} catch {
  console.error(`NOT_VERIFIED stage=${stage} fixtureRequests=${endpoint?.requestCount ?? 0}`);
  if (sendWitness) await reportFirstSendWitness(sendWitness);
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
