// @effect-diagnostics nodeBuiltinImport:off -- Read only the smoke harness's disposable database.
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";
import type { ElectronApplication } from "playwright-core";

/** Use the normal application quit path; a signal or nonzero exit never passes. */
export async function quitNormally(app: ElectronApplication, timeout: number): Promise<void> {
  const child = app.process();
  NodeAssert.equal(child.exitCode, null, "The desktop process had already exited.");
  NodeAssert.equal(child.signalCode, null, "The desktop process had already received a signal.");
  const controller = new AbortController();
  const { signal } = controller;
  try {
    const exited = NodeEvents.EventEmitter.once(child, "exit", { signal });
    // Pinned Playwright Electron's close() invokes Electron app.quit(), not window.close().
    const cleanQuit = Promise.all([app.close(), exited]);
    const deadline = NodeTimersPromises.setTimeout(timeout, undefined, { signal }).then(() => {
      throw new Error("Normal desktop quit did not finish before its deadline.");
    });
    const [, [exitCode, exitSignal]] = await Promise.race([cleanQuit, deadline]);
    NodeAssert.equal(exitCode, 0, "Normal desktop quit must exit successfully.");
    NodeAssert.equal(exitSignal, null, "Normal desktop quit must not require a signal.");
  } finally {
    controller.abort();
  }
}

export function readInstalledExchange({
  databasePath,
  botName,
  prompt,
  reply,
}: {
  readonly databasePath: string;
  readonly botName: string;
  readonly prompt: string;
  readonly reply: string;
}) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    db.exec("BEGIN");
    const binding = db
      .prepare(
        `SELECT c.binding_id AS id, b.thread_id AS thread
         FROM exodus_current_bindings c
         JOIN exodus_execution_bindings b ON b.binding_id=c.binding_id
         JOIN exodus_bots bot ON bot.bot_id=c.bot_id
         WHERE bot.name=? AND c.binding_kind='bot_main' AND b.status='valid'`,
      )
      .all(botName);
    if (binding.length === 0) return undefined;
    NodeAssert.equal(
      binding.length,
      1,
      "The installed smoke Bot must have one current Main binding.",
    );
    const [current] = binding;
    NodeAssert.ok(current);
    const { thread } = current;
    NodeAssert.ok(typeof thread === "string", "The current binding must identify a native thread.");
    const runs = db
      .prepare(
        `SELECT run_id AS id, status, json_extract(payload_json, '$.userMessageId') AS userMessageId
         FROM orchestration_v2_projection_runs WHERE thread_id=?`,
      )
      .all(thread);
    if (!runs.some(({ status }) => status === "completed")) return undefined;
    NodeAssert.equal(runs.length, 1, "The installed smoke must persist exactly one completed run.");
    const [run] = runs;
    NodeAssert.ok(run);
    const messages = db
      .prepare(
        `SELECT message_id AS id, role, run_id AS runId, streaming,
             json_extract(payload_json, '$.text') AS text
         FROM orchestration_v2_projection_messages
         WHERE thread_id=? AND (role='user' OR role='assistant') ORDER BY message_id`,
      )
      .all(thread);
    const user = messages.find(
      ({ id, role, text, streaming }) =>
        id === run.userMessageId && role === "user" && text === prompt && streaming === 0,
    );
    const assistant = messages.find(
      ({ role, runId, text, streaming }) =>
        role === "assistant" && runId === run.id && text === reply && streaming === 0,
    );
    if (user === undefined || assistant === undefined) return undefined;
    NodeAssert.equal(messages.length, 2, "The installed smoke must persist exactly one exchange.");
    return { binding: current, run, user, assistant };
  } finally {
    db.close();
  }
}

export async function waitForInstalledExchange(
  input: Parameters<typeof readInstalledExchange>[0],
  timeout: number,
) {
  const until = performance.now() + timeout;
  do {
    const exchange = readInstalledExchange(input);
    if (exchange !== undefined) return exchange;
    await NodeTimersPromises.setTimeout(100);
  } while (performance.now() < until);
  throw new Error("The exact completed installed exchange did not settle in SQLite.");
}
