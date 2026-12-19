import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeSqlite from "node:sqlite";

export async function startWorkerModelFixture(startEndpoint, userPrompt) {
  const jobs = [
    { prompt: userPrompt, title: "Journey local Worker", value: 42 },
    {
      prompt: `Ask a local Worker to calculate seven times eight and report it. Test ${NodeCrypto.randomUUID()}.`,
      title: "Journey second Worker",
      value: 56,
    },
  ].map(({ prompt, title, value }) => ({
    prompt,
    title,
    value,
    brief: `Worker exercise exactly: return ${value} as test text; do not call tools or touch files.`,
    workerText: `Journey Worker computed ${value}.`,
    returned: `Journey Main received Worker value ${value}.`,
    route: [],
  }));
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
    // Main retains prior tool results across turns. Bind each wake to the most recent
    // dispatch prompt and only consume its own status receipt after that wake.
    const dispatch = history.findLast(
      (message) => message.role === "user" && jobs.some((job) => hasText(message, job.prompt)),
    );
    const job = dispatch
      ? jobs.find((candidate) => hasText(dispatch, candidate.prompt))
      : jobs.find((candidate) => hasText(user, candidate.brief));
    NodeAssert.ok(job, "Unclassified synthetic Worker request");
    const { route, brief, workerText, title, returned, value } = job;
    if (!dispatch) {
      route.push("worker-replied");
      return { text: workerText }; // Text only, without tools or outbound actions.
    }
    const statusId = `worker-status-${value}`;
    if (wake && last?.role === "tool" && last.tool_call_id === statusId) {
      NodeAssert.ok(hasText(last, workerText));
      route.push("main-read-worker-result");
      return { text: returned };
    }
    if (wake) {
      if (!tools.includes(readStatus)) {
        NodeAssert.ok(!route.includes("main-discover-status"));
        route.push("main-discover-status");
        return toolCall(`worker-status-search-${value}`, "tool_search", { query: "task_status" });
      }
      route.push("main-read-terminal-status");
      return toolCall(statusId, readStatus, { taskId: wake[1] });
    }
    if (last?.role === "tool" && last.tool_call_id === `worker-start-${value}`) {
      if (!hasText(last, "childThreadId")) {
        route.push("main-no-worker-dispatch");
        return { text: "Worker start denied in test." };
      }
      route.push("main-acknowledged-dispatch");
      return { text: "Journey Main dispatched Worker." };
    }
    if (last?.role === "tool" && last.tool_call_id === `worker-search-${value}`) {
      NodeAssert.ok(tools.includes(startWorker));
      route.push("main-started-Worker");
      return toolCall(`worker-start-${value}`, startWorker, {
        requestId: `journey-local-worker-dispatch-${value}`,
        projectId: null,
        title,
        goal: "Compute a no-side-effect numerical result",
        completionCondition: "Return the value as plain text",
        prompt: brief,
      });
    }
    if (last?.role === "user" && hasText(last, job.prompt)) {
      route.push("main-discovered-dispatch");
      return toolCall(`worker-search-${value}`, "tool_search", { query: "exodus_start_worker" });
    }
    route.push("unexpected-model-request");
    throw new Error("Unclassified synthetic Worker request");
  }

  // Match on actual messages, not request order: Main's tool receipt and the child
  // request can reach the socket in either order. The fixture runs its synchronous
  // callback immediately after recording each request; it never inspects any private data.
  const replies = Array.from({ length: 8 * jobs.length }, () => {
    const chunks = [];
    return { chunks, beforeReply: () => chunks.push(replyTo(endpoint.requests.at(-1).body)) };
  });
  const endpoint = await startEndpoint(...replies);
  return {
    baseUrl: endpoint.baseUrl,
    get requestCount() {
      return endpoint.requestCount;
    },
    jobs,
    [Symbol.asyncDispose]: () => endpoint[Symbol.asyncDispose](),
  };
}

async function exerciseWorkerInbox({ page, timeline }, worker, jobs, draft, markStage) {
  const [{ title, workerText }, latest] = jobs;
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  const back = (view) => button(view.locator('[data-slot="worker-view-header"]'), "Back to origin");
  const input = page.locator('[data-slot="composer-input"]:visible');
  const chip = page.locator('[data-slot="composer-selection-chip"]:visible');
  const origin = timeline.getByText(latest.returned, { exact: true });
  markStage("worker-inbox-origin-draft");
  await back(worker).click();
  await origin.waitFor();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await input.fill(draft);
  NodeAssert.equal(await chip.count(), 0);

  markStage("worker-inbox-card-detail");
  const inbox = page.locator('[data-slot="navigation-inbox"]');
  await inbox.locator('[data-slot="navigation-inbox-toggle"]').click();
  const deck = inbox.locator('[data-inbox-page="cards"] [data-inbox-deck]').filter({
    has: page.getByText(latest.title, { exact: true }),
  });
  const tucked = deck.locator('[data-peek="1"][inert][aria-hidden="true"]');
  const expand = button(deck, "Expand group · 2 items");
  await expand.waitFor();
  await tucked.getByText(title, { exact: true }).waitFor({ state: "attached" });
  await expand.click();
  const collapse = button(deck, "Collapse group");
  await collapse.waitFor();
  await tucked.waitFor({ state: "detached" });
  NodeAssert.equal(
    await deck.evaluate((list) =>
      [...list.children].every((card) => card.getAnimations().length === 0),
    ),
    true,
    "Reduced motion should disable card movement",
  );
  const notices = deck.locator('[data-inbox-kind="bot"]:not([inert])');
  NodeAssert.equal(await notices.count(), jobs.length);
  for (const job of jobs) {
    const notice = notices.filter({ has: page.getByText(job.title, { exact: true }) });
    await button(notice, `Expand message: ${job.title}`).click();
    const source = button(notice, "Go to source");
    await source.waitFor();
    NodeAssert.equal(await button(deck, "Go to source").count(), 1);
    await button(notice, `Collapse message: ${job.title}`).click();
    await source.waitFor({ state: "hidden" });
  }
  markStage("worker-inbox-collapse-group");
  await collapse.click();
  await expand.waitFor();
  await tucked.getByText(title, { exact: true }).waitFor({ state: "attached" });
  NodeAssert.equal(await input.inputValue(), draft);

  markStage("worker-inbox-timeline");
  await button(inbox, "Timeline").click();
  markStage("worker-inbox-timeline-row");
  const history = inbox.locator("[data-inbox-timeline]");
  await history.waitFor();
  // Same-day deliveries close together appear in a collapsed source batch.
  const batch = history.locator("[data-inbox-batch]");
  if (await batch.isVisible()) await batch.click();
  const detail = page.locator('[data-slot="navigation-inbox-detail"]');
  for (const job of jobs) {
    await history.getByText(job.title, { exact: true }).click();
    markStage("worker-inbox-detail-heading");
    await detail.getByRole("heading", { name: job.title, exact: true }).waitFor();
    markStage("worker-inbox-detail-close");
    await button(detail, "Close").click();
    markStage("worker-inbox-detail-dismissed");
    await detail.waitFor({ state: "hidden" });
  }

  markStage("worker-activity-source-filter");
  await button(inbox, "View all activity").click();
  await inbox.locator('[data-slot="navigation-inbox-list"]').waitFor({ state: "hidden" });
  const feed = page.locator('[data-slot="activity-feed-view"]:visible');
  const deliveries = jobs.map((job) =>
    feed.locator('[data-entry-kind="work_delivery"][data-tone="completed"]').filter({
      has: page.getByText(job.title, { exact: true }),
    }),
  );
  markStage("worker-activity-delivery");
  for (const delivery of deliveries) await delivery.waitFor();
  markStage("worker-activity-environment");
  await button(feed, "Environment").click();
  await feed.locator('[data-category-pill="environment"][aria-pressed="true"]').waitFor();
  for (const delivery of deliveries) await delivery.waitFor({ state: "hidden" });
  markStage("worker-activity-background");
  await button(feed, "Background Work").click();
  await feed.locator('[data-category-pill="background-work"][aria-pressed="true"]').waitFor();
  for (const delivery of deliveries) {
    await delivery.getByText("Completed", { exact: true }).waitFor();
  }
  NodeAssert.equal(await input.inputValue(), draft);

  markStage("worker-activity-inspect-result");
  await button(deliveries[0], "Inspect").click();
  const inspected = page.locator('[data-slot="worker-view"]:visible').filter({
    has: page.getByRole("heading", { name: title, exact: true }),
  });
  await inspected
    .locator('[data-slot="worker-result-prose"]')
    .getByText(workerText, { exact: true })
    .waitFor();
  markStage("worker-bring-reference-without-send");
  await button(inspected, "Bring into conversation").click();
  await inspected.getByText("Added reference to conversation draft.", { exact: true }).waitFor();
  await back(inspected).click();
  await inspected.waitFor({ state: "hidden" });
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

function durableWorker(databasePath, conversationId, draft, { title, workerText, returned }) {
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

export async function exerciseWorker({ app, databasePath, conversationId, endpoint, markStage }) {
  const { jobs } = endpoint;
  try {
    for (const { prompt, title, returned } of jobs) {
      markStage("worker-dispatch-from-main");
      await app.page.locator('[data-slot="composer-input"]:visible').fill(prompt);
      await app.page.locator('[data-slot="composer-send-button"]:visible').click();
      await app.timeline.getByText(prompt, { exact: true }).waitFor();
      markStage("worker-card-visible");
      const open = app.page.getByRole("button", { name: `Open Worker: ${title}`, exact: true });
      await open.waitFor({ state: "visible" });
      NodeAssert.equal(
        await app.page.locator('[data-slot="worker-stack-trigger"]').count(),
        0,
        "Independent Main turns must not share a Worker stack",
      );
      const card = app.page.locator('[data-slot="worker-delegation"]').filter({ has: open });
      markStage("worker-result-returned-to-main");
      await app.timeline.getByText(returned, { exact: true }).waitFor();
      await card.and(app.page.locator('[data-status="completed"]')).waitFor({ state: "visible" });
    }
    markStage("worker-open-readonly-result");
    const latest = jobs.at(-1);
    await app.page
      .getByRole("button", { name: `Open Worker: ${latest.title}`, exact: true })
      .click();
    const worker = app.page.locator('[data-slot="worker-view"]:visible').filter({
      has: app.page.getByRole("heading", { name: latest.title, exact: true }),
    });
    await worker
      .locator('[data-slot="worker-result-prose"]')
      .getByText(latest.workerText, { exact: true })
      .waitFor();
    const draft = `Unsent follow-up ${NodeCrypto.randomUUID()}`;
    await exerciseWorkerInbox(app, worker, jobs, draft, markStage);
    markStage("worker-durable-origin-and-child");
    let expectedRequests = 0;
    for (const job of jobs) {
      durableWorker(databasePath, conversationId, draft, job);
      const count = (phase) => job.route.filter((entry) => entry === phase).length;
      NodeAssert.equal(count("main-started-Worker"), 1);
      NodeAssert.equal(count("worker-replied"), 1);
      NodeAssert.equal(count("main-read-terminal-status"), 1);
      NodeAssert.equal(count("main-read-worker-result"), 1);
      NodeAssert.equal(count("unexpected-model-request"), 0);
      expectedRequests += 6 + count("main-discover-status");
    }
    NodeAssert.equal(endpoint.requestCount, expectedRequests);
    console.log(
      "PASS: Main received each Worker result once. Both inbox cards and activity filters worked and the reference stayed in the unsent draft.",
    );
  } catch (failure) {
    console.error("Worker UI assertion", failure.message.slice(0, 400));
    console.error("Worker fixture routes:", JSON.stringify(jobs.map((job) => job.route)));
    throw failure;
  }
}
