import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";

import { readMainStopState } from "./main-stop-journey.mjs";

export async function exerciseNativeUserFork({
  app: { page, timeline },
  origin,
  conversationId,
  databasePath,
  endpoint,
  markStage,
  waitForProjection,
}) {
  const user = origin.messages.find((row) => row.role === "user");
  const reply = origin.messages.find((row) => row.role === "assistant").text;
  // Pi needs the next user entry to identify the end of the selected, completed turn.
  const laterPrompt = `Stay on Main ${NodeCrypto.randomUUID()}.`;
  const laterReply = `After the cut ${NodeCrypto.randomUUID()}.`;
  const childPrompt = `Continue the Fork ${NodeCrypto.randomUUID()}.`;
  const childReply = `Fork reply ${NodeCrypto.randomUUID()}.`;
  const draft = `Back on Main ${NodeCrypto.randomUUID()}.`;
  const resumedReply = `Main continued ${NodeCrypto.randomUUID()}.`;
  endpoint.enqueue(
    { chunks: [{ text: laterReply }] },
    { chunks: [{ text: childReply }] },
    { chunks: [{ text: resumedReply }] },
  );
  markStage("fork-main-second-turn");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-slot="composer-input"]').fill(laterPrompt);
  await page.locator('[data-slot="composer-send-button"]').click();
  await timeline.getByText(laterReply, { exact: true }).waitFor();
  const parentRuns = await waitForProjection(() => {
    const runs = readMainStopState(databasePath, conversationId)?.runs;
    return runs?.length === 2 && runs.every((run) => run.status === "completed") && runs;
  });
  NodeAssert.equal(endpoint.requestCount, 2);
  NodeAssert.equal(parentRuns[0].userMessageId, user.id);

  markStage("fork-select-historical-user-turn");
  const main = page.locator('[data-slot="exodus-composer"][data-target-kind="main"]:visible');
  const editor = main.locator('[data-slot="composer-input"]');
  await editor.fill(draft);
  const rail = page.locator('[data-slot="smart-branch-rail"]');
  await rail.getByRole("button", { name: user.text }).click();
  await page.locator('[data-slot="history-fork-trigger"]:visible').click();
  markStage("fork-native-layer-send");
  const layer = page.locator('[data-slot="fork-layer-view"]');
  const composer = layer.locator('[data-slot="fork-layer-composer"]');
  const forkEditor = composer.locator('[data-slot="composer-input"]');
  NodeAssert.equal(await forkEditor.inputValue(), "");
  await forkEditor.fill(childPrompt);
  await composer.locator('[data-slot="composer-send-button"]').click();
  await layer
    .locator('[data-slot="conversation-timeline-message"]')
    .getByText(childReply, { exact: true })
    .waitFor();

  markStage("fork-native-ancestry");
  NodeAssert.equal(endpoint.requestCount, 3);
  const history = JSON.stringify(endpoint.requests[2].body.messages);
  for (const required of [user.text, reply, childPrompt]) NodeAssert.ok(history.includes(required));
  for (const excluded of [laterPrompt, laterReply, draft])
    NodeAssert.ok(!history.includes(excluded));
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true, timeout: 750 });
  try {
    const query = db.prepare(
      `SELECT f.mode, f.status, f.origin_cut_run_id AS cut, r.status AS child
       FROM exodus_forks f JOIN exodus_execution_bindings b ON b.binding_id=f.binding_id
       JOIN orchestration_v2_projection_runs r ON r.thread_id=b.thread_id
       WHERE f.origin_binding_id=? AND f.origin_thread_id=? AND f.origin_conversation_id=?`,
    );
    const forks = await waitForProjection(() => {
      const rows = query.all(origin.binding.id, origin.binding.thread, conversationId);
      return rows.some((row) => row.child === "completed" && row.status === "active") && rows;
    });
    NodeAssert.equal(forks.length, 1);
    NodeAssert.equal(forks[0].mode, "native_fork");
    NodeAssert.equal(forks[0].status, "active");
    NodeAssert.equal(forks[0].child, "completed");
    NodeAssert.equal(forks[0].cut, parentRuns[0].id);
  } finally {
    db.close();
  }

  console.log(
    "PASS: a historical user turn opened a native Fork with only the selected Main prefix.",
  );

  markStage("fork-return-to-main");
  await layer.getByRole("button", { name: /^(Back to origin conversation|返回原对话)$/ }).click();
  await layer.waitFor({ state: "hidden" });
  await timeline.getByText(laterReply, { exact: true }).waitFor();
  await editor.waitFor({ state: "visible" });
  NodeAssert.equal(await editor.inputValue(), draft);
  markStage("fork-resume-main");
  await main.locator('[data-slot="composer-send-button"]').click();
  markStage("fork-resume-main-run");
  const resumed = await waitForProjection(() => {
    const state = readMainStopState(databasePath, conversationId);
    return (
      state?.runs.length === 3 && state.runs.every((run) => run.status === "completed") && state
    );
  });
  markStage("fork-resume-main-binding");
  NodeAssert.equal(resumed.id, origin.binding.id);
  NodeAssert.equal(resumed.thread, origin.binding.thread);
  NodeAssert.equal(endpoint.requestCount, 4);
  markStage("fork-resume-main-isolation");
  const mainHistory = JSON.stringify(endpoint.requests[3].body.messages);
  for (const required of [laterPrompt, laterReply, draft])
    NodeAssert.ok(mainHistory.includes(required));
  for (const excluded of [childPrompt, childReply]) NodeAssert.ok(!mainHistory.includes(excluded));
  const response = timeline.getByText(resumedReply, { exact: true });
  const latest = page.getByRole("button", { name: "Return to latest", exact: true });
  markStage("fork-resume-main-visible");
  await response.or(latest).first().waitFor();
  if (!(await response.isVisible())) await latest.click();
  await response.waitFor();
  console.log(
    "PASS: returning kept the Main draft, resumed the same thread, and left Fork turns separate.",
  );
}
