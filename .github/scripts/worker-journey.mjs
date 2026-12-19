import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";

const title = "Journey local Worker";
const brief = "Worker exercise exactly: return 42 as test text; do not call tools or touch files.";
const workerText = "Journey Worker computed 42.";
const ack = "Journey Main dispatched Worker.";
const returned = "Journey Main received Worker value 42.";

export async function startWorkerModelFixture(startEndpoint, userPrompt) {
  const route = [];
  const toolCall = (id, name, args) => ({ toolCalls: [{ id, name, arguments: args }] });
  const hasText = (message, fixture) => JSON.stringify(message?.content ?? "").includes(fixture);
  const startWorker = "mcp__exodus__exodus_start_worker";
  const readStatus = "mcp__exodus__task_status";

  function replyTo(body) {
    const history = body.messages ?? [];
    const last = history.at(-1);
    const user = history.findLast((message) => message.role === "user");
    const tools = (body.tools ?? []).map(({ function: spec }) => spec?.name);
    const wake = JSON.stringify(user?.content ?? "").match(
      /Worker (\S{1,512}) reached a terminal state/,
    );
    const status = history.findLast(
      (message) => message.role === "tool" && message.tool_call_id === "worker-status",
    );
    if (status) {
      NodeAssert.ok(hasText(status, workerText));
      route.push("main-read-worker-result");
      return { text: returned };
    }
    if (wake) {
      if (!tools.includes(readStatus)) {
        NodeAssert.ok(!route.includes("main-discover-status"));
        route.push("main-discover-status");
        return toolCall("worker-status-search", "tool_search", { query: "task_status" });
      }
      route.push("main-read-terminal-status");
      return toolCall("worker-status", readStatus, { taskId: wake[1] });
    }
    if (
      hasText(user, brief) &&
      !history.some((message) => message.role === "user" && hasText(message, userPrompt))
    ) {
      route.push("worker-replied");
      return { text: workerText }; // Deliberately text-only: no files, shell, or outbound actions.
    }
    if (last?.role === "tool" && last.tool_call_id === "worker-start") {
      if (!hasText(last, "childThreadId")) {
        route.push("main-no-worker-dispatch");
        return { text: "Worker start denied in test." };
      }
      route.push("main-acknowledged-dispatch");
      return { text: ack };
    }
    if (last?.role === "tool" && last.tool_call_id === "worker-search") {
      NodeAssert.ok(tools.includes(startWorker));
      route.push("main-started-Worker");
      return toolCall("worker-start", startWorker, {
        requestId: "journey-local-worker-dispatch",
        projectId: null,
        title,
        goal: "Compute a no-side-effect numerical result",
        completionCondition: "Return the value as plain text",
        prompt: brief,
      });
    }
    if (last?.role === "user" && hasText(last, userPrompt)) {
      route.push("main-discovered-dispatch");
      return toolCall("worker-search", "tool_search", { query: "exodus_start_worker" });
    }
    route.push("unexpected-model-request");
    throw new Error("Unclassified synthetic Worker request");
  }

  // Match on actual messages, not request order: Main's tool receipt and the child
  // request can reach the socket in either order. The fixture runs its synchronous
  // callback immediately after recording each request; it never inspects any private data.
  const replies = Array.from({ length: 8 }, () => {
    const chunks = [];
    return { chunks, beforeReply: () => chunks.push(replyTo(endpoint.requests.at(-1).body)) };
  });
  const endpoint = await startEndpoint(...replies);
  return {
    baseUrl: endpoint.baseUrl,
    get requestCount() {
      return endpoint.requestCount;
    },
    route,
    [Symbol.asyncDispose]: () => endpoint[Symbol.asyncDispose](),
  };
}

async function exerciseWorkerInbox({ page, timeline }, worker, draft, markStage) {
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const back = button(worker.locator('[data-slot="worker-view-header"]'), "Back to origin");
  const input = page.locator('[data-slot="composer-input"]:visible');
  const chip = page.locator('[data-slot="composer-selection-chip"]:visible');
  const origin = timeline.getByText(returned, { exact: true });
  markStage("worker-inbox-origin-draft");
  await back.click();
  await origin.waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await input.fill(draft);
  NodeAssert.equal(await chip.count(), 0);

  markStage("worker-inbox-card-detail");
  const inbox = page.locator('[data-slot="navigation-inbox"]');
  await inbox.locator('[data-slot="navigation-inbox-toggle"]').click();
  const notice = inbox.locator('[data-inbox-page="cards"] [data-inbox-kind="bot"]').filter({
    has: page.getByText(title, { exact: true }),
  });
  await button(notice, `Expand message: ${title}`).click();
  const source = button(notice, "Go to source");
  await source.waitFor();
  await button(notice, `Collapse message: ${title}`).click();
  await source.waitFor({ state: "hidden" });

  markStage("worker-inbox-timeline");
  await button(inbox, "Timeline").click();
  markStage("worker-inbox-timeline-row");
  await inbox.locator("[data-inbox-timeline]").waitFor();
  await inbox.locator("[data-inbox-timeline]").getByText(title, { exact: true }).click();
  markStage("worker-inbox-detail-heading");
  const detail = page.locator('[data-slot="navigation-inbox-detail"]');
  await detail.getByRole("heading", { name: title, exact: true }).waitFor();
  markStage("worker-inbox-detail-close");
  await button(detail, "Close").click();
  markStage("worker-inbox-detail-dismissed");
  await detail.waitFor({ state: "hidden" });

  markStage("worker-activity-source-filter");
  await button(inbox, "View all activity").click();
  await inbox.locator('[data-slot="navigation-inbox-list"]').waitFor({ state: "hidden" });
  const feed = page.locator('[data-slot="activity-feed-view"]:visible');
  const delivery = feed.locator('[data-entry-kind="work_delivery"][data-tone="completed"]').filter({
    has: page.getByText(title, { exact: true }),
  });
  markStage("worker-activity-delivery");
  await delivery.waitFor();
  markStage("worker-activity-environment");
  await button(feed, "Environment").click();
  await feed.locator('[data-category-pill="environment"][aria-pressed="true"]').waitFor();
  await delivery.waitFor({ state: "hidden" });
  markStage("worker-activity-background");
  await button(feed, "Background Work").click();
  await feed.locator('[data-category-pill="background-work"][aria-pressed="true"]').waitFor();
  await delivery.getByText("Completed", { exact: true }).waitFor();
  NodeAssert.equal(await input.inputValue(), draft);

  markStage("worker-activity-inspect-result");
  await button(delivery, "Inspect").click();
  await worker
    .locator('[data-slot="worker-result-prose"]')
    .getByText(workerText, { exact: true })
    .waitFor();
  markStage("worker-bring-reference-without-send");
  await button(worker, "Bring into conversation").click();
  await worker.getByText("Added reference to conversation draft.", { exact: true }).waitFor();
  await back.click();
  await worker.waitFor({ state: "hidden" });
  await origin.waitFor();
  markStage("worker-reference-preview");
  await button(chip, `Preview ${title}`).click();
  await page
    .locator('[data-slot="composer-chip-detail"]')
    .getByText(workerText, { exact: true })
    .waitFor();
  NodeAssert.equal(await chip.count(), 1);
  NodeAssert.equal(await input.inputValue(), draft);
  NodeAssert.equal(await timeline.getByText(draft, { exact: true }).count(), 0);
}

function durableWorker(databasePath, conversationId, draft) {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT w.work_item_id AS id, w.project_id AS project, current.thread_id AS originThread,
         COUNT(a.attempt_id) OVER (PARTITION BY w.work_item_id) AS attempts,
         a.attempt_id AS attempt, a.child_thread_id AS childThread,
         a.phase, a.terminal_outcome AS outcome, a.target_environment_id AS environment,
         a.result_source_id AS resultSource
       FROM exodus_work_items w
       JOIN exodus_execution_bindings current ON current.binding_id=w.origin_binding_id
       JOIN exodus_work_attempts a ON a.work_item_id=w.work_item_id
       WHERE w.origin_conversation_id=? AND w.title=?`,
      )
      .all(conversationId, title);
    NodeAssert.equal(rows.length, 1);
    const [row] = rows;
    NodeAssert.equal(row.attempts, 1);
    NodeAssert.equal(row.project, null);
    NodeAssert.equal(row.phase, "result_committed");
    NodeAssert.equal(row.outcome, "completed");
    NodeAssert.equal(row.environment, "local");
    NodeAssert.ok(row.resultSource);
    NodeAssert.notEqual(row.childThread, row.originThread);
    const settled = db.prepare(
      `SELECT COUNT(*) AS n FROM exodus_messages
       WHERE thread_id=? AND role='assistant' AND streaming=0
         AND json_extract(payload_json, '$.text')=?`,
    );
    NodeAssert.equal(settled.get(row.childThread, workerText).n, 1);
    NodeAssert.equal(settled.get(row.originThread, returned).n, 1);
    NodeAssert.equal(
      db
        .prepare("SELECT COUNT(*) AS n FROM exodus_messages WHERE instr(payload_json, ?) > 0")
        .get(draft).n,
      0,
    );
  } finally {
    db.close();
  }
}

export async function exerciseWorker({
  app,
  databasePath,
  conversationId,
  prompt,
  endpoint,
  markStage,
}) {
  try {
    markStage("worker-dispatch-from-main");
    await app.page.locator('[data-slot="composer-input"]').fill(prompt);
    await app.page.locator('[data-slot="composer-send-button"]').click();
    await app.timeline.getByText(prompt, { exact: true }).waitFor();
    markStage("worker-card-visible");
    const open = app.page.getByRole("button", { name: `Open Worker: ${title}`, exact: true });
    await open.waitFor({ state: "visible" });
    const card = app.page.locator('[data-slot="worker-delegation"]').filter({ has: open });
    markStage("worker-result-returned-to-main");
    await app.timeline.getByText(returned, { exact: true }).waitFor();
    await card.and(app.page.locator('[data-status="completed"]')).waitFor({ state: "visible" });
    markStage("worker-open-readonly-result");
    await open.click();
    const worker = app.page.locator('[data-slot="worker-view"]:visible').filter({
      has: app.page.getByRole("heading", { name: title, exact: true }),
    });
    await worker
      .locator('[data-slot="worker-result-prose"]')
      .getByText(workerText, { exact: true })
      .waitFor();
    const draft = `Unsent follow-up ${NodeCrypto.randomUUID()}`;
    await exerciseWorkerInbox(app, worker, draft, markStage);
    markStage("worker-durable-origin-and-child");
    durableWorker(databasePath, conversationId, draft);
    const count = (phase) => endpoint.route.filter((entry) => entry === phase).length;
    NodeAssert.equal(count("main-started-Worker"), 1);
    NodeAssert.equal(count("worker-replied"), 1);
    NodeAssert.equal(count("main-read-terminal-status"), 1);
    NodeAssert.equal(count("main-read-worker-result"), 1);
    NodeAssert.equal(count("unexpected-model-request"), 0);
    NodeAssert.equal(endpoint.requestCount, 6 + count("main-discover-status"));
    console.log(
      "PASS: Main received one Worker result. Inbox and activity exposed it and the reference stayed in the unsent draft.",
    );
  } catch (failure) {
    console.error("Worker fixture routes:", JSON.stringify(endpoint.route.slice(0, 8)));
    throw failure;
  }
}
