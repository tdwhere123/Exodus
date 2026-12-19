import * as NodeAssert from "node:assert/strict";
import * as NodeHttp from "node:http";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

const WITNESS = "exodus-test:main-reconnect";
const MAX_REQUEST_BYTES = 1024 * 1024;

function containsPrompt(content, prompt) {
  if (typeof content === "string") return content.includes(prompt);
  return (
    Array.isArray(content) &&
    content.some(
      (block) =>
        block?.type === "text" && typeof block.text === "string" && block.text.includes(prompt),
    )
  );
}

/** One non-streamed request body, two controlled SSE text deltas on the same response. */
export async function startReconnectModelFixture({ model, prompt, prefix, suffix }) {
  const release = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let requestCount = 0;
  let accepted = false;
  let prematurelyClosed = false;
  const listener = NodeHttp.createServer(async (incoming, response) => {
    const ordinal = ++requestCount;
    if (ordinal === 1) {
      response.once("close", () => {
        prematurelyClosed = !response.writableFinished;
        finished.resolve(response.writableFinished);
      });
    }
    try {
      if (ordinal !== 1 || incoming.method !== "POST" || incoming.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of incoming) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_REQUEST_BYTES) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (
        body.model !== model ||
        body.stream !== true ||
        !Array.isArray(body.messages) ||
        body.messages.filter(
          ({ role, content }) => role === "user" && containsPrompt(content, prompt),
        ).length !== 1
      ) {
        response.writeHead(400).end();
        return;
      }
      accepted = true;
      const envelope = {
        id: "chatcmpl-exodus-reconnect-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model,
      };
      function delta(value, finishReason = null) {
        response.write(
          `data: ${JSON.stringify({ ...envelope, choices: [{ index: 0, delta: value, finish_reason: finishReason }] })}\n\n`,
        );
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      delta({ role: "assistant" });
      delta({ content: prefix });
      await Promise.race([release.promise, finished.promise]);
      if (response.destroyed || response.writableEnded) return;
      delta({ content: suffix });
      delta({}, "stop");
      response.write(
        `data: ${JSON.stringify({
          ...envelope,
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })}\n\n`,
      );
      response.end("data: [DONE]\n\n");
    } catch {
      if (!response.destroyed) response.destroy();
    }
  });
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      listener.off("error", reject);
      resolve();
    });
  });
  const address = listener.address();
  NodeAssert.ok(address && typeof address === "object");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    get requestCount() {
      return requestCount;
    },
    get accepted() {
      return accepted;
    },
    get prematurelyClosed() {
      return prematurelyClosed;
    },
    finished: finished.promise,
    releaseSuffix: release.resolve,
    async [Symbol.asyncDispose]() {
      release.resolve();
      await new Promise((resolve) => {
        listener.close(resolve);
        listener.closeAllConnections();
      });
    },
  };
}

/** Call as an init script before pairing; all frames still travel directly through Chromium. */
export function installReconnectSocketWitness({ origin, key }) {
  if (typeof window !== "undefined" && (window !== window.top || window.location.origin !== origin))
    return;
  const target = new URL("/ws", origin);
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
  const Socket = globalThis.WebSocket;
  let sequence = 0;
  let closedByWitness = false;
  const active = new Map();
  const witness = {
    closeCurrent() {
      const open = [...active.entries()].filter(
        ([, entry]) => entry.socket.readyState === Socket.OPEN,
      );
      if (open.length !== 1) throw new Error("Expected one open product transport.");
      const [, entry] = open[0];
      if (!entry.received) throw new Error("The initial transport never received a frame.");
      entry.socket.addEventListener(
        "close",
        () => {
          closedByWitness = true;
        },
        { once: true },
      );
      const beforeDrop = sequence;
      entry.socket.close(4791);
      return beforeDrop;
    },
    reconnectedAfter(id) {
      return (
        closedByWitness &&
        [...active.entries()].some(
          ([next, entry]) => next > id && entry.received && entry.socket.readyState === Socket.OPEN,
        )
      );
    },
  };
  globalThis[Symbol.for(key)] = witness;
  globalThis.WebSocket = new Proxy(Socket, {
    construct(Constructor, args, newTarget) {
      const socket = Reflect.construct(Constructor, args, newTarget);
      const actual = new URL(socket.url);
      if (actual.origin === target.origin && actual.pathname === target.pathname) {
        const id = ++sequence;
        const entry = { socket, received: false };
        active.set(id, entry);
        socket.addEventListener(
          "message",
          () => {
            entry.received = true;
          },
          { once: true },
        );
        socket.addEventListener(
          "close",
          () => {
            active.delete(id);
          },
          { once: true },
        );
      }
      return socket;
    },
  });
}

export function addReconnectSocketWitness(page, origin) {
  return page.addInitScript(installReconnectSocketWitness, { origin, key: WITNESS });
}

export function reconnectSnapshot(databasePath, conversationId, botId) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const current = db
      .prepare(
        `SELECT c.binding_id AS id, b.thread_id AS thread
       FROM exodus_current_bindings c JOIN exodus_execution_bindings b ON c.binding_id=b.binding_id
       WHERE c.conversation_id=? AND c.bot_id=?`,
      )
      .all(conversationId, botId)
      .map((row) => ({ ...row }));
    if (current.length === 0) return undefined;
    NodeAssert.equal(current.length, 1);
    const bindings = db
      .prepare(
        "SELECT count(*) AS count FROM exodus_execution_bindings WHERE conversation_id=? AND bot_id=?",
      )
      .get(conversationId, botId).count;
    NodeAssert.equal(bindings, 1);
    const messages = db
      .prepare(
        `SELECT message_id AS id, role, streaming, payload_json
       FROM orchestration_v2_projection_messages
       WHERE thread_id=? ORDER BY role, message_id`,
      )
      .all(current[0].thread)
      .map(({ id, role, streaming, payload_json }) => ({
        id,
        role,
        streaming,
        text: JSON.parse(payload_json).text,
      }));
    return { binding: current[0], messages };
  } finally {
    db.close();
  }
}

async function waitForCompleted(readState, timeout) {
  const end = performance.now() + timeout;
  do {
    const snapshot = readState();
    if (snapshot?.messages.some(({ role, streaming }) => role === "assistant" && streaming === 0))
      return snapshot;
    await NodeTimersPromises.setTimeout(100);
  } while (performance.now() < end);
  throw new Error("No settled assistant projection after reconnect.");
}

export async function exerciseMainReconnect({
  app,
  assertSameHost,
  prompt,
  prefix,
  reply,
  endpoint,
  readState,
  selectJourneyBot,
  markStage,
  timeLimit,
  withTimeout,
}) {
  const { page, timeline } = app;
  const row = (text) => timeline.getByText(text, { exact: true });
  const exactlyOne = async (locator) => {
    await locator.waitFor({ state: "visible" });
    NodeAssert.equal(await locator.count(), 1);
  };

  markStage("main-reconnect-visible-prefix");
  await page.locator('[data-slot="composer-input"]').fill(prompt);
  await page.locator('[data-slot="composer-send-button"]').click();
  await exactlyOne(row(prompt));
  await exactlyOne(row(prefix));
  NodeAssert.equal(await row(reply).count(), 0);
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.equal(endpoint.accepted, true);

  markStage("main-reconnect-close-only-browser-rpc");
  assertSameHost();
  await reconnectBrowserRpc(page, timeLimit);
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.equal(endpoint.prematurelyClosed, false);
  NodeAssert.equal(await row(reply).count(), 0);
  assertSameHost();

  markStage("main-reconnect-same-stream-completes");
  endpoint.releaseSuffix();
  NodeAssert.equal(
    await withTimeout(endpoint.finished, "No clean response completion after browser reconnect"),
    true,
  );
  await exactlyOne(row(prompt));
  await exactlyOne(row(reply));
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.equal(endpoint.prematurelyClosed, false);

  markStage("main-reconnect-one-durable-exchange");
  const before = await waitForCompleted(readState, timeLimit);
  NodeAssert.deepEqual(
    before.messages.map(({ id, ...message }) => {
      NodeAssert.ok(id);
      return message;
    }),
    [
      { role: "assistant", streaming: 0, text: reply },
      { role: "user", streaming: 0, text: prompt },
    ],
  );
  NodeAssert.notEqual(before.messages[0].id, before.messages[1].id);

  markStage("main-reconnect-reload-readback");
  await page.reload({ waitUntil: "domcontentloaded" });
  await selectJourneyBot(page);
  await exactlyOne(row(prompt));
  await exactlyOne(row(reply));
  NodeAssert.deepEqual(readState(), before);
  NodeAssert.equal(endpoint.requestCount, 1);
  assertSameHost();
}

export async function reconnectBrowserRpc(page, timeLimit) {
  const dropped = await page.evaluate(
    (key) => ({
      documentStartedAt: performance.timeOrigin,
      id: globalThis[Symbol.for(key)].closeCurrent(),
    }),
    WITNESS,
  );
  await page.waitForFunction(
    ({ key, documentStartedAt, id }) =>
      performance.timeOrigin === documentStartedAt &&
      globalThis[Symbol.for(key)]?.reconnectedAfter(id) === true,
    { key: WITNESS, ...dropped },
    { timeout: timeLimit },
  );
}
