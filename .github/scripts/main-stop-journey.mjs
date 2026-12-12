import * as NodeAssert from "node:assert/strict";
import * as NodeSqlite from "node:sqlite";
import * as NodeTimersPromises from "node:timers/promises";

export function mainStopModelReplies({ reply, lateReply, modelReached, releaseStoppedReply }) {
  return [
    {
      chunks: [{ text: lateReply }],
      beforeReply: async () => {
        modelReached.resolve();
        await releaseStoppedReply.promise;
      },
    },
    { chunks: [{ text: reply }] },
  ];
}

export function readMainStopState(databasePath, conversationId) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    db.exec("BEGIN");
    const binding = db
      .prepare(
        `SELECT c.binding_id AS id, b.thread_id AS thread,
           json_extract(t.payload_json, '$.queuePause') AS pause
         FROM exodus_current_bindings c
         JOIN exodus_execution_bindings b ON c.binding_id=b.binding_id
         JOIN orchestration_v2_projection_threads t ON t.thread_id=b.thread_id
         WHERE c.conversation_id=?`,
      )
      .get(conversationId);
    if (!binding) return undefined;
    const runs = db
      .prepare(
        `SELECT run_id AS id, status, json_extract(payload_json, '$.userMessageId') AS userMessageId
         FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal`,
      )
      .all(binding.thread);
    const messages = db
      .prepare(
        `SELECT message_id AS id, role, run_id AS runId, streaming,
           json_extract(payload_json, '$.text') AS text
         FROM orchestration_v2_projection_messages WHERE thread_id=? ORDER BY message_id`,
      )
      .all(binding.thread);
    return {
      ...binding,
      pause: binding.pause === null ? null : JSON.parse(binding.pause),
      runs,
      messages,
    };
  } finally {
    db.close();
  }
}

async function waitForSnapshot(readState, ready, timeLimit) {
  const until = Date.now() + timeLimit;
  do {
    const state = readState();
    if (state && ready(state)) return state;
    await NodeTimersPromises.setTimeout(100);
  } while (Date.now() < until);
  throw new Error("Expected durable Main run state was not reached");
}

function readSecondTurnFailure(readState, nextPrompt, userProjectionSeen) {
  try {
    const state = readState();
    if (state) {
      const status = state.runs[1]?.status;
      const knownStatuses = [
        "preparing",
        "queued",
        "starting",
        "running",
        "waiting",
        "completed",
        "interrupted",
        "failed",
        "cancelled",
        "rolled_back",
      ];
      const pause =
        state.pause === null
          ? "missing"
          : state.pause.hold === null
            ? "cleared"
            : state.pause.hold?.reason === "user_stop"
              ? "user_stop"
              : "other";
      return {
        userProjectionSeen,
        durableUserSeen: state.messages.some(
          ({ role, text }) => role === "user" && text === nextPrompt,
        ),
        pause,
        secondStatus:
          status === undefined ? "absent" : knownStatuses.includes(status) ? status : "other",
      };
    }
  } catch {
    // An unavailable read must not replace the original journey failure.
  }
  return { userProjectionSeen, snapshot: "unavailable" };
}

export function assertSyntheticModelRequest(request, model, prompt) {
  NodeAssert.equal(request.method, "POST");
  NodeAssert.equal(request.url, "/v1/chat/completions");
  NodeAssert.equal(request.body.model, model);
  const user = request.body.messages.findLast(({ role }) => role === "user");
  NodeAssert.ok(JSON.stringify(user?.content ?? "").includes(prompt));
}

export async function exerciseMainStop({
  initialLink,
  openBot,
  selectJourneyBot,
  restartHost,
  readState,
  prompt,
  nextPrompt,
  reply,
  lateReply,
  endpoint,
  model,
  modelReached,
  releaseStoppedReply,
  markStage,
  timeLimit,
  withTimeout,
  readSecondTurnDiagnostic,
}) {
  let app = await openBot(initialLink);
  const input = () => app.page.locator('[data-slot="composer-input"]');
  const send = () => app.page.locator('[data-slot="composer-send-button"]');
  const stop = () => app.page.getByRole("button", { name: "Stop run", exact: true });
  const paused = () => app.page.getByText("Stopped · 0 queued paused", { exact: true });
  const resumeAndSend = () => app.page.getByRole("button", { name: "Resume & send", exact: true });
  const row = (text) => app.timeline.getByText(text, { exact: true });
  const exactlyOne = async (locator) => {
    await locator.waitFor({ state: "visible" });
    NodeAssert.equal(await locator.count(), 1);
  };
  const noLateReply = async (state) => {
    NodeAssert.ok(!state.messages.some(({ text }) => text?.includes(lateReply)));
    NodeAssert.equal(await app.timeline.getByText(lateReply).count(), 0);
  };

  markStage("main-stop-first-send");
  await input().fill(prompt);
  await send().click();
  await exactlyOne(row(prompt));
  await withTimeout(modelReached.promise, "No in-flight first Pi request");
  NodeAssert.equal(endpoint.requestCount, 1);
  assertSyntheticModelRequest(endpoint.requests[0], model, prompt);

  markStage("main-stop-disconnect");
  await stop().click();
  NodeAssert.equal(
    await withTimeout(endpoint.requests[0].disconnected, "The stopped Pi request stayed open"),
    true,
  );
  releaseStoppedReply.resolve();
  await paused().waitFor({ state: "visible" });
  await stop().waitFor({ state: "hidden" });
  const stopped = await waitForSnapshot(
    readState,
    ({ pause, runs }) => pause?.hold?.reason === "user_stop" && runs[0]?.status === "interrupted",
    timeLimit,
  );
  NodeAssert.equal(stopped.runs.length, 1);
  const [runA] = stopped.runs;
  NodeAssert.equal(stopped.pause.hold.runId, runA.id);
  NodeAssert.ok(Number.isInteger(stopped.pause.version) && stopped.pause.version > 0);
  NodeAssert.equal(
    stopped.messages.filter(({ role, text }) => role === "user" && text === prompt).length,
    1,
  );
  NodeAssert.ok(
    stopped.messages.some(({ id, text }) => id === runA.userMessageId && text === prompt),
  );
  await noLateReply(stopped);

  markStage("main-stop-reopen-persistent-pause");
  await app.context.close();
  app = await openBot(await restartHost());
  await paused().waitFor({ state: "visible" });
  await exactlyOne(row(prompt));
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.deepEqual(readState(), stopped);

  markStage("main-stop-explicit-resume-disposition");
  await input().fill(nextPrompt);
  await send().click();
  await resumeAndSend().waitFor({ state: "visible" });
  NodeAssert.equal(endpoint.requestCount, 1);
  NodeAssert.deepEqual(readState(), stopped);
  NodeAssert.equal(await row(nextPrompt).count(), 0);
  let userProjectionSeen = false;
  let completed;
  try {
    markStage("main-stop-resume-confirm-click");
    await resumeAndSend().click();
    markStage("main-stop-second-user-projection");
    await exactlyOne(row(nextPrompt));
    userProjectionSeen = true;
    markStage("main-stop-second-assistant-projection");
    await exactlyOne(row(reply));
    markStage("main-stop-second-turn-settlement");
    await paused().waitFor({ state: "hidden" });
    NodeAssert.equal(endpoint.requestCount, 2);
    assertSyntheticModelRequest(endpoint.requests[1], model, nextPrompt);
    NodeAssert.equal(
      await withTimeout(endpoint.requests[1].disconnected, "Second Pi request did not close"),
      false,
    );
    completed = await waitForSnapshot(
      readState,
      ({ runs, messages }) =>
        runs[1]?.status === "completed" &&
        messages.some(
          (message) =>
            message.text === reply && message.role === "assistant" && message.streaming === 0,
        ),
      timeLimit,
    );
  } catch (error) {
    const evidence = readSecondTurnFailure(readState, nextPrompt, userProjectionSeen);
    const boundary = await readSecondTurnDiagnostic?.(app.page, error).catch(() => "unavailable");
    console.error(
      "Main Stop second-turn evidence:",
      JSON.stringify({ ...evidence, ...(boundary === undefined ? {} : { boundary }) }),
    );
    throw error;
  }
  NodeAssert.equal(completed.id, stopped.id);
  NodeAssert.equal(completed.thread, stopped.thread);
  NodeAssert.deepEqual(completed.pause, { version: stopped.pause.version + 1, hold: null });
  NodeAssert.equal(completed.runs.length, 2);
  NodeAssert.deepEqual(completed.runs[0], runA);
  const runB = completed.runs[1];
  const usersB = completed.messages.filter(
    ({ role, text }) => role === "user" && text === nextPrompt,
  );
  const repliesB = completed.messages.filter(
    ({ role, text }) => role === "assistant" && text === reply,
  );
  NodeAssert.equal(usersB.length, 1);
  NodeAssert.equal(usersB[0].id, runB.userMessageId);
  NodeAssert.equal(repliesB.length, 1);
  NodeAssert.equal(repliesB[0].runId, runB.id);
  await noLateReply(completed);

  markStage("main-stop-fresh-document-no-replay");
  await app.page.reload({ waitUntil: "domcontentloaded" });
  await selectJourneyBot(app.page);
  for (const text of [prompt, nextPrompt, reply]) await exactlyOne(row(text));
  await paused().waitFor({ state: "hidden" });
  NodeAssert.equal(endpoint.requestCount, 2);
  NodeAssert.deepEqual(readState(), completed);
  await noLateReply(completed);
}
