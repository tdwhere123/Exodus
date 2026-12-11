// Same verification on each revision. Fixtures stay in a disposable profile; messages enter
// through the built browser UI, not a database insert, request mock, or retired CLI send.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [, , checkout, mode] = process.argv;
assert.ok(checkout && [undefined, "--fixture-only", "--preflight-only"].includes(mode));
const repo = fs.realpathSync(checkout);
const absolute = (relative) => path.join(repo, relative);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "exodus-conversation-journey-"));
const home = path.join(temp, "profile");
const databasePath = path.join(home, "userdata", "statev2.sqlite");
const hostEnvironment = {
  HOME: temp,
  XDG_CONFIG_HOME: path.join(temp, "config"),
  XDG_DATA_HOME: path.join(temp, "data"),
  TMPDIR: temp,
  PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
  LANG: "C.UTF-8",
  EXODUS_HOME: home,
  EXODUS_TELEMETRY_ENABLED: "false",
  EXODUS_DISABLE_AUTO_UPDATE: "true",
};
const bot = { id: "journey-bot", name: "Journey bot", conversation: "journey-main" };
const model = { provider: "journey-fixture", id: "deterministic", instance: "pi" };
const modelSelection = { instanceId: model.instance, model: `${model.provider}/${model.id}` };
const prompt = `Confirm receipt of test id ${randomUUID()}.`;
const reply = `Receipt ${randomUUID()}.`;
const timeLimit = 45_000;
let stage = "fixture";
let failureClass = "prerequisite";
let host;
let browser;
let endpoint;
let observedPage;
const composerSamples = {};

function seededProfile() {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 });
  fs.copyFileSync(absolute("scripts/fixtures/desktop-launch/statev2.sqlite"), databasePath);
  const db = new DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main,
        default_provider_instance_id, default_model, version, created_at, updated_at)
       VALUES (?, ?, '#73786a', 'active', 1, ?, ?, 1, ?, ?)`,
    ).run(bot.id, bot.name, modelSelection.instanceId, modelSelection.model, now, now);
    db.prepare(
      `INSERT INTO exodus_conversations
        (conversation_id, kind, bot_id, version, created_at, updated_at)
       VALUES (?, 'main', ?, 1, ?, ?)`,
    ).run(bot.conversation, bot.id, now, now);
    assert.equal(
      db
        .prepare("SELECT count(*) AS count FROM exodus_current_bindings WHERE conversation_id=?")
        .get(bot.conversation).count,
      0,
    );
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

function pinnedPiPreflight() {
  assert.equal(`${process.platform}-${process.arch}`, "linux-x64");
  const pins = JSON.parse(fs.readFileSync(absolute("pins.json"), "utf8"));
  const pin = pins.pi.artifacts["linux-x64"];
  // The package exports only the import condition. Resolve the same installed package
  // that the bundled Host loads, not an arbitrary executable named pi on the runner.
  const packageDirectory = fs.realpathSync(
    absolute(path.join("apps/server/node_modules", pin.package)),
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(packageDirectory, "package.json"), "utf8")).version,
    pins.pi.version,
  );
  const entry = path.join(packageDirectory, pin.executableSubpath);
  const hash = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  assert.equal(hash(entry), pin.sha256);
  for (const [file, digest] of Object.entries(pin.executionGuardInputs)) {
    assert.equal(hash(path.join(path.dirname(entry), file)), digest);
  }
  const version = execFileSync(process.execPath, [entry, "--version"], {
    cwd: temp,
    env: hostEnvironment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 12_000,
  }).trim();
  assert.equal(version, pins.pi.version);
  console.log(`Pinned Linux Pi ${pins.pi.version}: package, guards and CLI version verified.`);
}

function configureModel() {
  const agentDir = path.join(home, "pi", "agent");
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        [model.provider]: {
          baseUrl: endpoint.baseUrl,
          api: "openai-completions",
          apiKey: "fixture-only", // Not an account credential; the loopback fixture requires no auth.
          models: [
            { id: model.id, name: "Deterministic model", contextWindow: 32_768, maxTokens: 4_096 },
          ],
        },
      },
    }),
    { mode: 0o600 },
  );
  // Pi is the only permitted model backend; inherit no model keys, config, or other accounts.
  const otherDrivers = [
    "codex",
    "claudeAgent",
    "cursor",
    "grok",
    "muse",
    "opencode",
    "antigravity",
  ];
  fs.writeFileSync(
    path.join(home, "userdata", "settings.json"),
    JSON.stringify({
      defaultModelSelection: modelSelection,
      providerInstances: Object.fromEntries(
        otherDrivers.map((id) => [id, { driver: id, enabled: false }]),
      ),
    }),
    { mode: 0o600 },
  );
}

async function withTimeout(promise, description, ms = timeLimit) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      promise,
      sleep(ms, undefined, { signal: controller.signal, ref: false }).then(() => {
        throw new Error(description);
      }),
    ]);
  } finally {
    controller.abort();
  }
}

async function startHost() {
  const listen = net.createServer();
  listen.listen(0, "127.0.0.1");
  await once(listen, "listening");
  const { port } = listen.address();
  await new Promise((resolve, reject) =>
    listen.close((error) => (error ? reject(error) : resolve())),
  );
  const cli = spawn(
    process.execPath,
    [
      absolute("apps/server/dist/bin.mjs"),
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--no-browser",
    ],
    { cwd: temp, env: hostEnvironment, stdio: ["ignore", "pipe", "pipe"] },
  );
  host = cli;
  cli.stderr.resume();
  // A bootstrap token is printed by 'serve'. Capture only the URL in memory, never emit
  // stdout, raw errors, or browser traces that might contain the link.
  const ready = Promise.withResolvers();
  const output = createInterface({ input: cli.stdout });
  output.on("line", (line) => {
    const url = /(?:Pairing URL|pairingUrl):\s*(\S+)/i.exec(line)?.[1];
    if (url !== undefined) ready.resolve(url);
  });
  const onExit = () => ready.reject(new Error("Host exited before startup"));
  cli.once("error", ready.reject);
  cli.once("exit", onExit);
  try {
    const url = new URL(await withTimeout(ready.promise, "No startup pairing URL"));
    assert.equal(url.origin, `http://127.0.0.1:${port}`);
    assert.equal(url.pathname, "/pair");
    assert.ok(new URLSearchParams(url.hash.slice(1)).has("token"));
    return url;
  } finally {
    output.close();
    cli.stdout.resume();
    cli.off("exit", onExit);
  }
}

async function stopHost() {
  const cli = host;
  host = undefined;
  if (!cli?.pid || cli.exitCode !== null || cli.signalCode !== null) return;
  const terminated = once(cli, "exit");
  cli.kill("SIGTERM");
  try {
    await withTimeout(terminated, "Host shutdown timeout", 7_000);
  } catch {
    cli.kill("SIGKILL");
    await withTimeout(terminated, "Host cleanup timeout", 3_000);
    throw new Error("Host needed forced termination");
  }
}

async function openBot(link) {
  const context = await browser.newContext();
  const page = await context.newPage();
  observedPage = page;
  page.setDefaultTimeout(timeLimit);
  page.setDefaultNavigationTimeout(timeLimit);
  await page.goto(link.href, { waitUntil: "domcontentloaded" });
  await page.waitForURL((url) => url.origin === link.origin && !/^\/pair\/?$/.test(url.pathname));
  await page
    .locator('[data-relation="contacts-rail"]')
    .getByRole("button", {
      name: new RegExp(bot.name),
    })
    .click();
  return {
    context,
    page,
    timeline: page.locator('[data-slot="conversation-timeline-message"]'),
  };
}

async function composerSnapshot() {
  if (!observedPage || observedPage.isClosed()) return undefined;
  return withTimeout(
    observedPage.evaluate((marker) => {
      const visible = (element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return Boolean(rect.width && rect.height && style.visibility === "visible");
      };
      const category = (value, allowed) => (allowed.includes(value) ? value : "other");
      const select = (selector) => Array.from(document.querySelectorAll(selector)).slice(0, 6);
      const count = (selector) => document.querySelectorAll(selector).length;
      return {
        inputCount: count('[data-slot="composer-input"]'),
        inputs: select('[data-slot="composer-input"]').map((element) => ({
          tag: category(element.tagName, ["TEXTAREA", "INPUT", "DIV"]),
          visible: visible(element),
          disabled:
            element.matches(":disabled") || element.getAttribute("aria-disabled") === "true",
          readOnly: element.hasAttribute("readonly"),
          matchesFixture: "value" in element && element.value === marker,
          empty: "value" in element && element.value === "",
        })),
        sendCount: count('[data-slot="composer-send-button"]'),
        send: select('[data-slot="composer-send-button"]').map((element) => ({
          visible: visible(element),
          disabled:
            element.matches(":disabled") || element.getAttribute("aria-disabled") === "true",
        })),
        targets: select('[data-slot="exodus-composer"]').map((element) =>
          category(element.getAttribute("data-target-kind"), ["main", "room", "fork", "none"]),
        ),
        threadStatus: select('[data-slot="exodus-composer"]').map((element) =>
          category(element.getAttribute("data-thread-status"), ["ready", "loading", "unavailable"]),
        ),
        placement: select("[data-composer-placement]").map((element) =>
          category(element.getAttribute("data-composer-placement"), ["dock", "float"]),
        ),
        sendState: select('[data-slot="composer-send-status"]').map((element) =>
          category(element.getAttribute("data-status"), ["sending", "queued", "unknown", "error"]),
        ),
        readOnlyNotes: count('[data-slot="composer-readonly-note"]'),
        timelineRows: count('[data-slot="conversation-timeline-message"]'),
      };
    }, prompt),
    "Composer diagnostic timeout",
    1_000,
  ).catch(() => undefined);
}

function failureDatabaseCounts() {
  if (!fs.existsSync(databasePath)) return undefined;
  const db = new DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    const counts = db
      .prepare(
        `SELECT count(*) AS bindings,
        COALESCE(sum(status = 'valid'), 0) AS valid,
        COALESCE(sum(EXISTS (SELECT 1 FROM exodus_current_bindings c WHERE c.binding_id=b.binding_id)), 0) AS currentBindings
       FROM exodus_execution_bindings b WHERE b.conversation_id=? AND b.bot_id=?`,
      )
      .get(bot.conversation, bot.id);
    const messages = db
      .prepare(
        `SELECT count(*) AS projectedMessages,
        COALESCE(sum(m.role='user' AND json_extract(m.payload_json, '$.text')=?), 0) AS userMarkers,
        COALESCE(sum(m.role='assistant' AND json_extract(m.payload_json, '$.text')=?), 0) AS assistantMarkers
       FROM orchestration_v2_projection_messages m
       JOIN exodus_execution_bindings b ON m.thread_id=b.thread_id
       WHERE b.conversation_id=? AND b.bot_id=?`,
      )
      .get(prompt, reply, bot.conversation, bot.id);
    return { ...counts, ...messages };
  } finally {
    db.close();
  }
}

function persistedExchange() {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const binding = db
      .prepare(
        `SELECT c.binding_id AS id, b.thread_id AS thread FROM exodus_current_bindings c
       JOIN exodus_execution_bindings b ON c.binding_id=b.binding_id
       WHERE c.conversation_id=? AND c.bot_id=?`,
      )
      .get(bot.conversation, bot.id);
    if (!binding) return undefined;
    const messages = db
      .prepare(
        `SELECT message_id AS id, role, streaming, payload_json
       FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY message_id`,
      )
      .all(binding.thread)
      .flatMap((row) => {
        const { text } = JSON.parse(row.payload_json);
        return text === prompt || text === reply
          ? [{ id: row.id, role: row.role, text, streaming: row.streaming }]
          : [];
      });
    if (!messages.some((row) => row.role === "user" && row.text === prompt && row.streaming === 0))
      return undefined;
    if (
      !messages.some((row) => row.role === "assistant" && row.text === reply && row.streaming === 0)
    )
      return undefined;
    assert.equal(messages.length, 2);
    return { binding, messages };
  } finally {
    db.close();
  }
}

async function waitForPersistedExchange() {
  const until = Date.now() + timeLimit;
  do {
    const exchange = persistedExchange();
    if (exchange) return exchange;
    await sleep(100);
  } while (Date.now() < until);
  throw new Error("Two settled messages were not persisted");
}

try {
  seededProfile();
  console.log("Disposable release-format fixture verified; Bot has no current binding.");
  if (mode !== "--fixture-only") {
    stage = "pinned-pi";
    pinnedPiPreflight();
  }
  if (mode === undefined) {
    stage = "built-artifacts";
    for (const asset of ["apps/server/dist/bin.mjs", "apps/server/dist/client/index.html"]) {
      fs.accessSync(absolute(asset), fs.constants.R_OK);
    }

    stage = "model-fixture";
    const fixture = await import(
      pathToFileURL(absolute("apps/server/test/testkit/model/localModelEndpoint.ts")).href
    );
    const modelReached = Promise.withResolvers();
    endpoint = await fixture.startLocalModelEndpoint({
      chunks: [{ text: reply }],
      beforeReply: async () => modelReached.resolve(),
    });
    configureModel();

    stage = "protected-chromium";
    const { chromium } = createRequire(absolute("apps/web/package.json"))("playwright");
    browser = await chromium.launch({ chromiumSandbox: true, env: hostEnvironment });
    console.log("Chromium launched with its sandbox enabled.");

    failureClass = "product";
    stage = "initial-host-bootstrap";
    const initialLink = await startHost();
    stage = "initial-pairing-and-bot-open";
    let app = await openBot(initialLink);
    const input = app.page.locator('[data-slot="composer-input"]');
    const send = app.page.locator('[data-slot="composer-send-button"]');
    stage = "composer-visible";
    await input.waitFor({ state: "visible" });
    composerSamples.beforeFill = await composerSnapshot();
    stage = "composer-fill";
    await input.fill(prompt);
    composerSamples.afterFill = await composerSnapshot();
    stage = "composer-click";
    await send.click();
    composerSamples.afterClick = await composerSnapshot();
    stage = "user-message-projected";
    await app.timeline.getByText(prompt, { exact: true }).waitFor();
    stage = "loopback-request";
    await withTimeout(modelReached.promise, "No loopback model request");
    stage = "first-reply";
    await app.timeline.getByText(reply, { exact: true }).waitFor();
    stage = "loopback-request-content";
    assert.equal(endpoint.requestCount, 1);
    const request = endpoint.requests[0];
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/v1/chat/completions");
    assert.equal(request.body.model, model.id);
    assert.ok(
      request.body.messages.some(
        ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt),
      ),
    );

    stage = "first-settled-exchange";
    const before = await waitForPersistedExchange();
    stage = "host-stop";
    await app.context.close();
    await stopHost();
    stage = "host-restart";
    const restartedLink = await startHost();
    stage = "fresh-pairing-and-history";
    app = await openBot(restartedLink);
    for (const text of [prompt, reply]) {
      const row = app.timeline.getByText(text, { exact: true });
      await row.waitFor();
      assert.equal(await row.count(), 1);
    }
    assert.equal(endpoint.requestCount, 1);
    stage = "durable-binding-and-messages";
    assert.deepEqual(persistedExchange(), before);
    console.log(
      "PASS: browser first send, one Pi model request, and a persisted reply after Host restart.",
    );
  } else {
    console.log("Prerequisite check only; no browser journey was run.");
  }
} catch {
  // Raw exceptions can echo the pairing URL, a request body or a token from a product log.
  console.error(
    `FAIL class=${failureClass} stage=${stage} fixtureRequests=${endpoint?.requestCount ?? 0}`,
  );
  if (failureClass === "product") {
    // Only explicitly allowed, bounded UI enums or numeric SQLite evidence. Never output
    // page content, raw locator errors, model payloads, credential strings, or screenshots.
    const failure = await composerSnapshot();
    console.error(`Composer evidence: ${JSON.stringify({ ...composerSamples, failure })}`);
    try {
      console.error(`Disposable DB evidence: ${JSON.stringify(failureDatabaseCounts())}`);
    } catch {
      console.error("Disposable DB evidence: unavailable");
    }
  }
  process.exitCode = 1;
} finally {
  let cleanupFailed = false;
  await Promise.all(
    [browser?.close(), stopHost(), endpoint?.[Symbol.asyncDispose]()].map((operation) =>
      operation?.catch(() => {
        cleanupFailed = true;
      }),
    ),
  );
  fs.rmSync(temp, { recursive: true, force: true });
  if (cleanupFailed) {
    console.error("FAIL class=cleanup stage=close-isolated-processes");
    process.exitCode = 1;
  }
}
