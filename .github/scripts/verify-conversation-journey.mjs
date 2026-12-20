// Fixtures stay in a disposable profile. Messages enter through the built browser UI,
// not a database insert, request mock, or retired CLI send.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeURL from "node:url";

import {
  approvalEvidenceCounts,
  approvalModelReplies,
  approvalWorkspace,
  approvedWrite,
  exerciseDeniedApproval,
} from "./approval-journey.mjs";
import { exerciseAllowedApproval } from "./approval-allow-journey.mjs";
import {
  exerciseExtensions,
  exerciseLocalExtension,
  exerciseRegistryExtension,
} from "./extension-journey.mjs";
import { exerciseExtensionAuthor, extensionAuthorReplies } from "./extension-author-journey.mjs";
import { startJourneyPublisher } from "./extension-publisher-journey.mjs";
import { accessModelReplies } from "./project-execution-journey.mjs";
import { exerciseProjectFiles } from "./files-journey.mjs";
import { exerciseNativeUserFork } from "./main-fork-journey.mjs";
import {
  addReconnectSocketWitness,
  exerciseMainReconnect,
  reconnectSnapshot,
  startReconnectModelFixture,
} from "./main-reconnect-journey.mjs";
import { interruptReceipt, retryAfterReload } from "./main-retry-journey.mjs";
import { exerciseMainStop, mainStopModelReplies, readMainStopState } from "./main-stop-journey.mjs";
import { exerciseRich, richModelReplies } from "./rich-journey.mjs";
import {
  exerciseRoom,
  exerciseRoomHandoff,
  room,
  roomDiagnosticCounts,
  roomHandoffRounds,
} from "./room-journey.mjs";
import { exerciseWorker, startWorkerModelFixture } from "./worker-journey.mjs";
import {
  exerciseWorkerProject,
  startWorkerProjectModelFixture,
} from "./worker-project-journey.mjs";
import { exerciseFileListener } from "./file-listener-journey.mjs";
import { exerciseSettings } from "./settings-journey.mjs";
import {
  exerciseAccess,
  exerciseDailyFiles,
  exerciseInbox,
  exerciseOnboarding,
} from "./workspace-journey.mjs";

const [, , checkout, mode, journey = "main"] = process.argv;
NodeAssert.ok(process.argv.length <= 5, "Unexpected journey argument");
NodeAssert.ok(
  checkout && [undefined, "--fixture-only", "--preflight-only", "--browser"].includes(mode),
);
NodeAssert.ok(
  [
    "main",
    "onboarding",
    "inbox",
    "settings",
    "extensions",
    "extension-local",
    "extension-registry",
    "extension-author",
    "daily-files",
    "project-access",
    "file-listener",
    "main-reconnect",
    "main-retry",
    "room-reconnect",
    "room-draft",
    "room-handoff",
    "main-stop",
    "room",
    "room-coordinator",
    "approval",
    "approval-allow",
    "rich",
    "files",
    "worker",
    "worker-project",
  ].includes(journey),
);
const workspaceJourney = {
  extensions: exerciseExtensions,
  "extension-local": exerciseLocalExtension,
  "extension-registry": exerciseRegistryExtension,
  "extension-author": exerciseExtensionAuthor,
  inbox: exerciseInbox,
  "daily-files": exerciseDailyFiles,
  "project-access": exerciseAccess,
  "file-listener": exerciseFileListener,
}[journey];
const onboarding = journey === "onboarding";
const retryMode = journey === "main-retry";
const roomReconnect = journey === "room-reconnect";
const retryRequests = [];
const mainStopMode = journey === "main-stop";
const reconnectMode = journey === "main-reconnect";
const filesMode = journey === "files";
const richMode = journey === "rich";
const workerMode = journey === "worker";
const workerProjectMode = journey === "worker-project";
const roomDraft = journey === "room-draft";
const handoffMode = journey === "room-handoff";
const accessMode = journey === "project-access";
const freshSchema =
  onboarding || accessMode || richMode || workerMode || workerProjectMode || reconnectMode;
if (
  freshSchema ||
  journey === "settings" ||
  workspaceJourney ||
  mainStopMode ||
  retryMode ||
  roomReconnect ||
  roomDraft ||
  handoffMode
) {
  NodeAssert.equal(mode, "--browser");
}
const roomCoordinatorMode = journey === "room-coordinator" || roomDraft;
const approvalAllowMode = journey === "approval-allow";
const approvalMode = journey === "approval" || approvalAllowMode;
const roomMode =
  journey === "room" || roomReconnect || roomCoordinatorMode || approvalMode || handoffMode;
const guests = handoffMode ? [room.invitee, room.reviewer] : roomMode ? [room.invitee] : [];
const approvalWrite = approvalAllowMode ? approvedWrite : undefined;
const browserMode = mode === undefined || mode === "--browser";
const repo = NodeFS.realpathSync(checkout);
const absolute = (relative) => NodePath.join(repo, relative);
const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-conversation-journey-"));
const home = NodePath.join(temp, "profile");
const databasePath = NodePath.join(home, "userdata", "statev2.sqlite");
const hostEnvironment = {
  HOME: temp,
  XDG_CONFIG_HOME: NodePath.join(temp, "config"),
  XDG_DATA_HOME: NodePath.join(temp, "data"),
  TMPDIR: temp,
  PATH: [NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(NodePath.delimiter),
  LANG: "C.UTF-8",
  EXODUS_HOME: home,
  EXODUS_TELEMETRY_ENABLED: "false",
  EXODUS_DISABLE_AUTO_UPDATE: "true",
};
const bot = { id: "journey-bot", name: "Journey bot", conversation: "journey-main" };
const model = { provider: "journey-fixture", id: "deterministic", instance: "pi" };
const modelSelection = { instanceId: model.instance, model: `${model.provider}/${model.id}` };
const prompt = approvalMode
  ? `Request permission to write the synthetic fixture marker for test ${NodeCrypto.randomUUID()}.`
  : workerMode
    ? `Ask a local Worker to calculate six times seven and then report the result. Test ${NodeCrypto.randomUUID()}.`
    : `Confirm receipt of test id ${NodeCrypto.randomUUID()}.`;
const reconnectPrefix = `Receipt ${NodeCrypto.randomUUID()}.`;
const reconnectSuffix = " The same response finished.";
const reply = approvalMode
  ? approvalAllowMode
    ? "The approved synthetic test file was written."
    : "The test write was denied. No file was written."
  : reconnectMode
    ? reconnectPrefix + reconnectSuffix
    : roomCoordinatorMode
      ? `${reconnectPrefix} Literal @all and @${room.invitee.name} in a Bot reply.`
      : reconnectPrefix;
const timeLimit = 45_000;
let stage = "fixture";
let failureClass = "prerequisite";
let host;
let browser;
let endpoint;
let observedPage;
const roomReply = Promise.withResolvers();
const releaseStoppedReply = Promise.withResolvers();
const composerSamples = {};
const mainRpc = { requests: 0, exits: [] };

const mainErrorTags = new Set([
  "configuration_unavailable",
  "internal_fault",
  "permission_denied",
  "request_conflict",
  "target_invalidated",
  "unknown_outcome",
  "version_conflict",
  "EnvironmentAuthorizationError",
]);
const modelReadinessReasons = new Set([
  "effort_unavailable",
  "model_unavailable",
  "provider_unavailable",
  "unconfigured",
]);

function seededProfile() {
  NodeFS.accessSync(databasePath, NodeFS.constants.R_OK);
  const db = new NodeSqlite.DatabaseSync(databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON; BEGIN");
    const now = new Date().toISOString();
    const insertBot = db.prepare(
      `INSERT INTO exodus_bots (bot_id, name, identity_color, lifecycle, is_main,
        default_provider_instance_id, default_model, version, created_at, updated_at)
       VALUES (?, ?, '#73786a', 'active', ?, ?, ?, 1, ?, ?)`,
    );
    const insertMain = db.prepare(
      `INSERT INTO exodus_conversations
        (conversation_id, kind, bot_id, version, created_at, updated_at)
       VALUES (?, 'main', ?, 1, ?, ?)`,
    );
    const bindingCount = db.prepare(
      "SELECT count(*) AS count FROM exodus_current_bindings WHERE conversation_id=?",
    );
    const contacts = [bot, ...guests];
    for (const contact of contacts) {
      const selection =
        contact === bot ? modelSelection.model : `${model.provider}/${contact.model}`;
      insertBot.run(
        contact.id,
        contact.name,
        contact === bot ? 1 : 0,
        modelSelection.instanceId,
        selection,
        now,
        now,
      );
      insertMain.run(contact.conversation, contact.id, now, now);
      NodeAssert.equal(bindingCount.get(contact.conversation).count, 0);
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

async function pinnedPiPreflight() {
  // Resolve the host boundary from the checkout under test.
  const HostProcess = await import(
    NodeURL.pathToFileURL(absolute("packages/shared/src/host/process/HostProcess.ts")).href
  );
  NodeAssert.equal(HostProcess.Platform.defaultValue(), "linux");
  NodeAssert.equal(HostProcess.Architecture.defaultValue(), "x64");
  const pins = JSON.parse(NodeFS.readFileSync(absolute("pins.json"), "utf8"));
  const pin = pins.pi.artifacts["linux-x64"];
  // The package exports only the import condition. Resolve the same installed package
  // that the bundled Host loads, not an arbitrary executable named pi on the runner.
  const packageDirectory = NodeFS.realpathSync(
    absolute(NodePath.join("apps/server/node_modules", pin.package)),
  );
  NodeAssert.equal(
    JSON.parse(NodeFS.readFileSync(NodePath.join(packageDirectory, "package.json"), "utf8"))
      .version,
    pins.pi.version,
  );
  const entry = NodePath.join(packageDirectory, pin.executableSubpath);
  const hash = (file) =>
    NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");
  NodeAssert.equal(hash(entry), pin.sha256);
  for (const [file, digest] of Object.entries(pin.executionGuardInputs)) {
    NodeAssert.equal(hash(NodePath.join(NodePath.dirname(entry), file)), digest);
  }
  const version = NodeChildProcess.execFileSync(process.execPath, [entry, "--version"], {
    cwd: temp,
    env: hostEnvironment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 12_000,
  }).trim();
  NodeAssert.equal(version, pins.pi.version);
  console.log(`Pinned Linux Pi ${pins.pi.version}: package, guards and CLI version verified.`);
}

function configureModel() {
  const agentDir = NodePath.join(home, "pi", "agent");
  NodeFS.mkdirSync(agentDir, { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(
    NodePath.join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        [model.provider]: {
          baseUrl: endpoint.baseUrl,
          api: "openai-completions",
          apiKey: "fixture-only", // Not an account credential; the loopback fixture requires no auth.
          models: [
            { id: model.id, name: "Deterministic model", contextWindow: 32_768, maxTokens: 4_096 },
            ...guests.map((guest) => ({
              id: guest.model,
              name: guest === room.invitee ? "Room recipient model" : "Room reviewer model",
              contextWindow: 32_768,
              maxTokens: 4_096,
            })),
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
  NodeFS.writeFileSync(
    NodePath.join(home, "userdata", "settings.json"),
    JSON.stringify({
      ...(onboarding || accessMode ? {} : { defaultModelSelection: modelSelection }),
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
      NodeTimersPromises.setTimeout(ms, undefined, { signal: controller.signal, ref: false }).then(
        () => {
          throw new Error(description);
        },
      ),
    ]);
  } finally {
    controller.abort();
  }
}

async function startHost() {
  const listen = NodeNet.createServer();
  listen.listen(0, "127.0.0.1");
  await NodeEvents.once(listen, "listening");
  const { port } = listen.address();
  await new Promise((resolve, reject) =>
    listen.close((error) => (error ? reject(error) : resolve())),
  );
  const cli = NodeChildProcess.spawn(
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
  // Keep only known bootstrap categories. Both streams can contain credentials.
  let reason;
  const classify = (text) => {
    reason ??= ["EADDRINUSE", "SQLITE_BUSY", "SQLITE_LOCKED", "ENOSPC", "EACCES", "EEXIST"].find(
      (code) => text.includes(code),
    );
  };
  const observeStderr = (chunk) => classify(String(chunk));
  cli.stderr.on("data", observeStderr);
  // A bootstrap token is printed by 'serve'. Capture only the URL in memory, never emit
  // stdout, raw errors, or browser traces that might contain the link.
  const ready = Promise.withResolvers();
  const output = NodeReadline.createInterface({ input: cli.stdout });
  output.on("line", (line) => {
    classify(line);
    const url = /(?:Pairing URL|pairingUrl):\s*(\S+)/i.exec(line)?.[1];
    if (url !== undefined) ready.resolve(url);
  });
  const onExit = () => ready.reject(new Error("Host exited before startup"));
  cli.once("error", ready.reject);
  cli.once("exit", onExit);
  let phase = "wait-pairing";
  try {
    const link = await withTimeout(ready.promise, "No startup pairing URL");
    phase = "parse-pairing";
    const url = new URL(link);
    phase = "check-origin";
    NodeAssert.equal(url.origin, `http://127.0.0.1:${port}`);
    phase = "check-path";
    NodeAssert.equal(url.pathname, "/pair");
    phase = "check-fragment";
    NodeAssert.ok(new URLSearchParams(url.hash.slice(1)).has("token"));
    return url;
  } catch (failure) {
    console.error(
      "Host startup evidence:",
      JSON.stringify({
        phase,
        reason,
        spawned: Boolean(cli.pid),
        exit: cli.exitCode,
        signal: cli.signalCode,
      }),
    );
    throw failure;
  } finally {
    cli.stderr.off("data", observeStderr);
    cli.stderr.resume();
    output.close();
    cli.stdout.resume();
    cli.off("exit", onExit);
  }
}

async function stopHost() {
  const cli = host;
  host = undefined;
  if (!cli?.pid || cli.exitCode !== null || cli.signalCode !== null) return;
  const terminated = NodeEvents.once(cli, "exit");
  cli.kill("SIGTERM");
  try {
    await withTimeout(terminated, "Host shutdown timeout", 7_000);
  } catch {
    cli.kill("SIGKILL");
    await withTimeout(terminated, "Host cleanup timeout", 3_000);
    throw new Error("Host needed forced termination");
  }
}

function rpcFramePackets(payload) {
  if (typeof payload !== "string" || payload.length > 262_144) return [];
  try {
    const decoded = JSON.parse(payload);
    return Array.isArray(decoded) ? decoded : [decoded];
  } catch {
    return [];
  }
}

function safeRpcError(error) {
  const tag = mainErrorTags.has(error?._tag) ? error._tag : "other";
  const reason =
    error?.detail?._tag === "model_readiness" && modelReadinessReasons.has(error.detail.reason)
      ? error.detail.reason
      : undefined;
  return reason === undefined ? { tag } : { tag, reason };
}

function observeMainRpc(page, origin) {
  // Observe only the browser's existing local transport. Correlate one synthetic Main
  // send with its terminal response; keep no frame, payload, auth link or token.
  page.on("websocket", (socket) => {
    const target = new NodeURL.URL(socket.url());
    if (target.origin !== origin.replace(/^http/, "ws") || target.pathname !== "/ws") return;
    const pending = new Set();
    socket.on("framesent", ({ payload }) => {
      for (const packet of rpcFramePackets(payload)) {
        if (
          packet?._tag !== "Request" ||
          packet.tag !== "exodus.command.dispatch" ||
          packet.payload?.command !== "main.send" ||
          packet.payload.payload?.botId !== bot.id ||
          packet.payload.payload?.text !== prompt ||
          !["string", "number"].includes(typeof packet.id)
        )
          continue;
        if (pending.size < 4) pending.add(String(packet.id));
        mainRpc.requests++;
        if (retryMode) retryRequests.push(packet.payload);
      }
    });
    socket.on("framereceived", ({ payload }) => {
      for (const packet of rpcFramePackets(payload)) {
        if (
          packet?._tag !== "Exit" ||
          !pending.delete(String(packet.requestId)) ||
          mainRpc.exits.length >= 4
        )
          continue;
        const exit = packet.exit;
        if (exit?._tag === "Success" && exit.value?.command === "main.send") {
          const outcome = exit.value.outcome;
          mainRpc.exits.push(
            outcome?.kind === "error"
              ? { kind: "command_error", ...safeRpcError(outcome.error) }
              : { kind: outcome?.kind === "success" ? "accepted" : "unexpected_response" },
          );
        } else if (exit?._tag === "Failure" && Array.isArray(exit.cause)) {
          mainRpc.exits.push({
            kind: "rpc_failure",
            cause: exit.cause.slice(0, 4).map((entry) => {
              if (entry?._tag === "Fail") return { kind: "failure", ...safeRpcError(entry.error) };
              if (entry?._tag === "Die") return { kind: "defect" };
              return { kind: entry?._tag === "Interrupt" ? "interrupted" : "other" };
            }),
          });
        } else {
          mainRpc.exits.push({ kind: "unexpected_response" });
        }
      }
    });
  });
}

async function openPairedWindow(link, observePage) {
  const context = await browser.newContext({
    locale: "en-US",
    ...(filesMode || workspaceJourney ? { viewport: { width: 1440, height: 900 } } : {}),
  });
  const page = await context.newPage();
  observedPage = page;
  observePage?.(page, link.origin);
  if (!roomMode && !filesMode) observeMainRpc(page, link.origin);
  if (reconnectMode || roomReconnect) await addReconnectSocketWitness(page, link.origin);
  if (retryMode) await page.addInitScript(interruptReceipt, link.origin);
  page.setDefaultTimeout(timeLimit);
  page.setDefaultNavigationTimeout(timeLimit);
  await page.goto(link.href, { waitUntil: "domcontentloaded" });
  await page.waitForURL((url) => url.origin === link.origin && !/^\/pair\/?$/.test(url.pathname));
  return { context, page };
}

async function selectJourneyBot(page) {
  await page
    .locator('[data-relation="contacts-rail"]')
    .getByRole("button", {
      name: new RegExp(bot.name),
    })
    .click();
}

async function openBot(link, observePage) {
  const { context, page } = await openPairedWindow(link, observePage);
  await selectJourneyBot(page);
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
          category(element.getAttribute("data-thread-status"), [
            "ready",
            "no_thread",
            "unbound",
            "loading",
            "error",
          ]),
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
  if (!NodeFS.existsSync(databasePath)) return undefined;
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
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
       FROM exodus_messages m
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
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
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
       FROM exodus_messages WHERE thread_id=? ORDER BY message_id`,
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
    NodeAssert.equal(messages.length, 2);
    return { binding, messages };
  } finally {
    db.close();
  }
}

async function waitForProjection(readReady) {
  const until = Date.now() + timeLimit;
  do {
    const result = readReady();
    if (result) return result;
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < until);
  throw new Error("The expected projection did not settle");
}

function verifyLoopbackRequest(expectedModel) {
  NodeAssert.equal(endpoint.requestCount, 1);
  const request = endpoint.requests[0];
  NodeAssert.equal(request.method, "POST");
  NodeAssert.equal(request.url, "/v1/chat/completions");
  NodeAssert.equal(request.body.model, expectedModel);
  NodeAssert.ok(
    request.body.messages.some(
      ({ role, content }) => role === "user" && JSON.stringify(content).includes(prompt),
    ),
  );
}

try {
  NodeFS.mkdirSync(NodePath.dirname(databasePath), { recursive: true, mode: 0o700 });
  if (!freshSchema) {
    const { createJourneyDatabase } = await import(
      NodeURL.pathToFileURL(absolute("apps/server/test/testkit/sqlite/journeyDatabase.ts")).href
    );
    await createJourneyDatabase(databasePath);
    seededProfile();
  }
  if (roomMode) {
    NodeAssert.deepEqual(roomDiagnosticCounts(databasePath), { rooms: 0 });
    if (approvalMode)
      NodeAssert.deepEqual(
        approvalEvidenceCounts(databasePath, approvalWorkspace(temp), approvalWrite),
        {
          matchingRequests: 0,
          pending: 0,
          resolvedDeclines: 0,
          markerExists: false,
        },
      );
    console.log(
      "Disposable release-format fixture verified; all Bots are unbound and the Room does not exist.",
    );
  } else if (!freshSchema) {
    console.log("Disposable release-format fixture verified; Bot has no current binding.");
  }
  if (mode !== "--fixture-only") {
    stage = "pinned-pi";
    await pinnedPiPreflight();
  }
  if (browserMode) {
    stage = "built-artifacts";
    for (const asset of ["apps/server/dist/bin.mjs", "apps/server/dist/client/index.html"]) {
      NodeFS.accessSync(absolute(asset), NodeFS.constants.R_OK);
    }

    stage = "extension-publisher";
    await using registry =
      journey === "extension-registry"
        ? await startJourneyPublisher(repo, temp, withTimeout)
        : undefined;
    if (registry) hostEnvironment.EXODUS_EXTENSION_CATALOG_PORT = registry.port;
    stage = "model-fixture";
    const fixture = await import(
      NodeURL.pathToFileURL(absolute("apps/server/test/testkit/model/localModelEndpoint.ts")).href
    );
    const modelReached = Promise.withResolvers();
    const handoff = handoffMode ? roomHandoffRounds(bot, model.id) : undefined;
    const richTitle = richMode ? `Journey comparison ${NodeCrypto.randomUUID()}` : null;
    const nextPrompt = mainStopMode ? `Send after Stop test ${NodeCrypto.randomUUID()}.` : null;
    const lateReply = mainStopMode ? `Late reply ${NodeCrypto.randomUUID()}.` : null;
    if (nextPrompt !== null) {
      endpoint = await fixture.startLocalModelEndpoint(
        ...mainStopModelReplies({ reply, lateReply, modelReached, releaseStoppedReply }),
      );
    } else if (handoff) {
      endpoint = await fixture.startLocalModelEndpoint(
        ...handoff.map(({ reply }) => ({ chunks: [{ text: reply }] })),
      );
    } else if (reconnectMode) {
      endpoint = await startReconnectModelFixture({
        model: model.id,
        prompt,
        prefix: reconnectPrefix,
        suffix: reconnectSuffix,
      });
    } else if (journey === "extension-author") {
      endpoint = await fixture.startLocalModelEndpoint(...(await extensionAuthorReplies()));
    } else if (workerMode) {
      endpoint = await startWorkerModelFixture(fixture.startLocalModelEndpoint, prompt);
    } else if (workerProjectMode) {
      endpoint = await startWorkerProjectModelFixture(fixture.startLocalModelEndpoint, temp);
    } else if (richTitle !== null) {
      endpoint = await fixture.startLocalModelEndpoint(
        ...richModelReplies({ title: richTitle, reply }),
      );
    } else if (accessMode) {
      endpoint = await fixture.startLocalModelEndpoint(...accessModelReplies(temp));
    } else if (approvalMode) {
      endpoint = await fixture.startLocalModelEndpoint(
        ...approvalModelReplies(reply, approvalWrite),
      );
    } else {
      endpoint = await fixture.startLocalModelEndpoint({
        chunks: [{ text: reply }],
        beforeReply: async () => {
          modelReached.resolve();
          if (roomMode) await roomReply.promise;
        },
      });
    }
    configureModel();

    stage = "protected-chromium";
    const { chromium } = NodeModule.createRequire(absolute("apps/web/package.json"))("playwright");
    browser = await chromium.launch({ chromiumSandbox: true, env: hostEnvironment });
    console.log("Chromium launched with its sandbox enabled.");

    failureClass = "product";
    stage = freshSchema ? "empty-profile-migrations" : "initial-host-bootstrap";
    const initialLink = await startHost();
    const markStage = (next) => {
      stage = next;
    };
    if (onboarding) {
      const { page } = await openPairedWindow(initialLink);
      await exerciseOnboarding({ page, bot, prompt, reply, endpoint, markStage });
      verifyLoopbackRequest(model.id);
      console.log(
        "PASS: unconfigured Bot kept its first draft and sent once after model selection.",
      );
    } else if (journey === "settings") {
      await exerciseSettings({ openBot, initialLink, rpcFramePackets, withTimeout, markStage });
      NodeAssert.equal(endpoint.requestCount, 0);
      console.log("PASS: settings survived reload and a second page with zero model requests.");
    } else if (workspaceJourney) {
      stage = "workspace-pairing";
      const openWorkspace = accessMode ? openPairedWindow : openBot;
      const app = await openWorkspace(initialLink);
      await workspaceJourney({
        app,
        registry,
        endpoint,
        page: app.page,
        bot,
        prompt,
        markStage,
        temp,
        databasePath,
        async reopen(whileStopped) {
          await app.context.close();
          await stopHost();
          await whileStopped?.();
          return openWorkspace(await startHost());
        },
      });
      if (journey === "extension-author") {
        console.log(
          "PASS: Bot-authored packages required human approval before private installation.",
        );
      } else if (accessMode) {
        console.log(
          "PASS: Pi project access tracked grant, downgrade and revocation across restart.",
        );
      } else {
        NodeAssert.equal(endpoint.requestCount, 0);
        console.log(`PASS: ${journey} completed with zero model requests.`);
      }
    } else if (reconnectMode) {
      await stopHost();
      stage = "main-reconnect-seed-unbound-bot";
      seededProfile();
      stage = "main-reconnect-pairing";
      const link = await startHost();
      const originalHost = host;
      await exerciseMainReconnect({
        app: await openBot(link),
        assertSameHost() {
          NodeAssert.ok(originalHost?.pid);
          NodeAssert.equal(host, originalHost);
          NodeAssert.equal(originalHost.exitCode, null);
          NodeAssert.equal(originalHost.signalCode, null);
        },
        prompt,
        prefix: reconnectPrefix,
        reply,
        endpoint,
        readState: () => reconnectSnapshot(databasePath, bot.conversation, bot.id),
        selectJourneyBot,
        markStage,
        timeLimit,
        withTimeout,
      });
      console.log(
        "PASS: one Main reply crossed a witnessed browser RPC reconnect without replay and survived reload.",
      );
    } else if (workerProjectMode) {
      await stopHost();
      seededProfile();
      stage = "worker-project-main-bootstrap";
      let app = await openBot(await startHost());
      await exerciseWorkerProject({
        app,
        bot,
        databasePath,
        endpoint,
        markStage,
        waitForProjection,
        withTimeout,
        async reopen() {
          await app.context.close();
          await stopHost();
          app = await openBot(await startHost());
          return app;
        },
      });
    } else if (workerMode) {
      await stopHost();
      seededProfile();
      stage = "worker-main-bootstrap";
      await exerciseWorker({
        app: await openBot(await startHost()),
        databasePath,
        conversationId: bot.conversation,
        prompt,
        endpoint,
        markStage,
      });
    } else if (richTitle !== null) {
      // The tuple schema must be initialized by the current Host before seeding.
      await stopHost();
      stage = "rich-seed-unbound-bot";
      seededProfile();
      stage = "rich-main-bootstrap";
      await exerciseRich({
        initialLink: await startHost(),
        openBot,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        databasePath,
        conversationId: bot.conversation,
        title: richTitle,
        prompt,
        reply,
        endpoint,
        waitForPersistedExchange: () => waitForProjection(persistedExchange),
        markStage,
      });
    } else if (filesMode) {
      await exerciseProjectFiles({
        initialLink,
        openBot,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        temp,
        markStage,
      });
      stage = "files-no-model";
      NodeAssert.equal(endpoint.requestCount, 0);
      console.log(
        "PASS: registered a disposable project, edited its Markdown in the browser, and verified exact disk bytes and reopened preview after Host restart; zero model requests.",
      );
    } else if (approvalMode) {
      stage = "approval-pairing";
      const exerciseApproval = approvalAllowMode ? exerciseAllowedApproval : exerciseDeniedApproval;
      await exerciseApproval({
        initialLink,
        openPairedWindow,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        timeLimit,
        markStage,
        temp,
        databasePath,
        coordinator: bot,
        prompt,
        reply,
        endpoint,
      });
    } else if (handoff) {
      stage = "room-handoff-pairing";
      await exerciseRoomHandoff({
        initialLink,
        openPairedWindow,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        markStage,
        databasePath,
        coordinator: bot,
        rounds: handoff,
        endpoint,
        timeLimit,
      });
      console.log(
        "PASS: Three Room members received one request each in order. Prior replies reached the next recipient. All three receipts survived Host restart without replay.",
      );
    } else if (roomMode) {
      stage = "room-pairing";
      await exerciseRoom({
        initialLink,
        openPairedWindow,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        markStage,
        databasePath,
        coordinator: bot,
        ...(roomCoordinatorMode ? { coordinatorModel: model.id } : {}),
        reconnect: roomReconnect,
        restoreDraft: roomDraft,
        prompt,
        reply,
        modelReached: () => withTimeout(modelReached.promise, "No Room loopback request"),
        releaseReply: () => roomReply.resolve(),
        verifyRequest: verifyLoopbackRequest,
        timeLimit,
      });
      console.log(
        roomCoordinatorMode
          ? "PASS: Unmentioned Room send reached only its Coordinator. Literal @ text in its reply did not broadcast. Reopened with the same messages and receipt after Host restart."
          : "PASS: Room @ reached only the invited Bot, showed activity and a reply, and reopened with the same messages and receipt after Host restart.",
      );
    } else if (nextPrompt !== null) {
      stage = "main-stop-pairing";
      await exerciseMainStop({
        initialLink,
        openBot,
        selectJourneyBot,
        restartHost: async () => {
          await stopHost();
          return startHost();
        },
        readState: () => readMainStopState(databasePath, bot.conversation),
        prompt,
        nextPrompt,
        reply,
        lateReply,
        endpoint,
        model: model.id,
        modelReached,
        releaseStoppedReply,
        markStage,
        timeLimit,
        withTimeout,
      });
      console.log(
        "PASS: browser stopped a real Pi request, reopened a paused Main, and resumed with one new settled reply and no replay.",
      );
    } else {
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
      if (retryMode)
        await app.page.evaluate((text) => {
          globalThis[Symbol.for("exodus-test:interrupt-prompt")] = text;
        }, prompt);
      await send.click();
      composerSamples.afterClick = await composerSnapshot();
      if (retryMode) {
        stage = "main-retry-lost-receipt";
        const committed = await waitForProjection(persistedExchange);
        await retryAfterReload({
          markStage,
          page: app.page,
          selectJourneyBot,
          requests: retryRequests,
          waitForProjection,
        });
        NodeAssert.deepEqual(mainRpc.exits, [{ kind: "accepted" }, { kind: "accepted" }]);
        NodeAssert.deepEqual(persistedExchange(), committed);
      }
      stage = "user-message-projected";
      await app.timeline.getByText(prompt, { exact: true }).waitFor();
      stage = "loopback-request";
      await withTimeout(modelReached.promise, "No loopback model request");
      stage = "first-reply";
      await app.timeline.getByText(reply, { exact: true }).waitFor();
      stage = "loopback-request-content";
      verifyLoopbackRequest(model.id);

      stage = "first-settled-exchange";
      const before = await waitForProjection(persistedExchange);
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
        NodeAssert.equal(await row.count(), 1);
      }
      NodeAssert.equal(endpoint.requestCount, 1);
      stage = "durable-binding-and-messages";
      if (retryMode) NodeAssert.equal(retryRequests.length, 2);
      NodeAssert.deepEqual(persistedExchange(), before);
      console.log(
        "PASS: browser first send, one Pi model request, and a persisted reply after Host restart.",
      );
      if (retryMode) {
        console.log("PASS: lost Main receipt recovered with the same envelope and no replay.");
      } else {
        await exerciseNativeUserFork({
          app,
          origin: before,
          conversationId: bot.conversation,
          databasePath,
          endpoint,
          markStage,
          waitForProjection,
        });
        NodeAssert.deepEqual(persistedExchange(), before);
      }
    }
  } else {
    console.log("Prerequisite check only; no browser journey was run.");
  }
} catch {
  // Raw exceptions can echo the pairing URL, a request body or a token from a product log.
  console.error(
    `FAIL class=${failureClass} stage=${stage} fixtureRequests=${endpoint?.requestCount ?? 0}`,
  );
  if (failureClass === "product" && !filesMode) {
    // Only explicitly allowed, bounded UI enums or numeric SQLite evidence. Never output
    // page content, raw locator errors, model payloads, credential strings, or screenshots.
    if (!roomMode) console.error(`Main RPC evidence: ${JSON.stringify(mainRpc)}`);
    const failure = await composerSnapshot();
    console.error(`Composer evidence: ${JSON.stringify({ ...composerSamples, failure })}`);
    try {
      const counts = roomMode ? roomDiagnosticCounts(databasePath) : failureDatabaseCounts();
      console.error(`Disposable DB evidence: ${JSON.stringify(counts)}`);
      if (approvalMode) {
        console.error(
          `Approval evidence: ${JSON.stringify(approvalEvidenceCounts(databasePath, approvalWorkspace(temp), approvalWrite))}`,
        );
      }
    } catch {
      console.error("Disposable DB evidence: unavailable");
    }
  }
  process.exitCode = 1;
} finally {
  roomReply.resolve();
  releaseStoppedReply.resolve();
  let cleanupFailed = false;
  await Promise.all(
    [browser?.close(), stopHost(), endpoint?.[Symbol.asyncDispose]()].map((operation) =>
      operation?.catch(() => {
        cleanupFailed = true;
      }),
    ),
  );
  NodeFS.rmSync(temp, { recursive: true, force: true });
  if (cleanupFailed) {
    console.error("FAIL class=cleanup stage=close-isolated-processes");
    process.exitCode = 1;
  }
}
