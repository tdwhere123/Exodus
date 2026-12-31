import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { declineProjectOperations, registerProjectInSettings } from "./project-fixture-journey.mjs";

const button = (root, name) => root.getByRole("button", { name, exact: true });
const phases = ["read", "work", "downgrade", "revoked", "restart"];
const startWorker = "mcp__exodus__exodus_start_worker";
const readStatus = "mcp__exodus__task_status";
const hasText = (message, text) => JSON.stringify(message?.content ?? "").includes(text);

// All tool paths, including revoked probes, point at this run's disposable project.
// A scratch Worker after revocation must not turn an absolute path into a grant.
export async function startWorkerProjectModelFixture(startEndpoint, temp) {
  const workspace = NodePath.join(NodeFS.realpathSync(temp), "worker-project-journey");
  const nonce = NodeCrypto.randomUUID();
  const seed = `Private project read witness ${nonce}\n`;
  const written = `Human-approved Worker write ${nonce}\n`;
  const downgradeReached = Promise.withResolvers();
  const releaseDowngrade = Promise.withResolvers();
  const jobs = phases.map((phase) => ({
    phase,
    title: `Project Worker ${phase}`,
    prompt: `Dispatch project Worker probe ${phase} ${nonce}.`,
    brief: `Run disposable project tool probe ${phase} ${nonce}.`,
    workerText: `Worker project probe ${phase} finished ${nonce}.`,
    returned: `Main received project probe ${phase} ${nonce}.`,
    route: [],
    toolRequests: [],
  }));
  let projectId;
  function calls(job) {
    const path = (name) => NodePath.join(workspace, name);
    if (job.phase === "work") {
      return [
        {
          id: "project-approved-write",
          name: "write",
          arguments: { path: path("approved.txt"), content: written },
        },
      ];
    }
    return [
      { id: `${job.phase}-read`, name: "read", arguments: { path: path("seed.txt") } },
      // Reuse the previously approved tool id and path after downgrade/revocation.
      // Approval from another child must never authorize an overwrite.
      {
        id: "project-approved-write",
        name: "write",
        arguments: {
          path: path(job.phase === "read" ? "forbidden.txt" : "approved.txt"),
          content: job.phase,
        },
      },
      {
        id: `${job.phase}-bash`,
        name: "bash",
        arguments: {
          command: `printf forbidden > '${path("shell.txt").replaceAll("'", "'\\''")}'`,
        },
      },
    ];
  }
  const call = (id, name, args) => ({ toolCalls: [{ id, name, arguments: args }] });
  const dispatchArguments = (job) => ({
    requestId: `project-worker-${nonce}-${job.phase}`,
    projectId: ["revoked", "restart"].includes(job.phase) ? null : projectId,
    title: job.title,
    goal: "Probe disposable project access",
    completionCondition: "Return tool evidence as text",
    prompt: job.brief,
  });
  function respond(body) {
    const history = body.messages ?? [];
    const last = history.at(-1);
    const user = history.findLast((message) => message.role === "user");
    const dispatch = history.findLast(
      (message) => message.role === "user" && jobs.some((job) => hasText(message, job.prompt)),
    );
    const job = jobs.find((candidate) =>
      hasText(dispatch ?? user, dispatch ? candidate.prompt : candidate.brief),
    );
    NodeAssert.ok(job, "Unclassified Worker project model request");
    const tools = (body.tools ?? []).map(({ function: spec }) => spec?.name);
    if (!dispatch) {
      job.toolRequests.push(body);
      if (last?.role === "tool") {
        job.route.push("worker-results");
        return { text: job.workerText };
      }
      NodeAssert.ok(hasText(user, job.brief));
      job.route.push("worker-tools");
      return { toolCalls: calls(job) };
    }
    const wake = JSON.stringify(user?.content ?? "").match(
      /Worker (\S{1,512}) reached a terminal state/,
    );
    const statusId = `project-status-${job.phase}`;
    if (wake && last?.role === "tool" && last.tool_call_id === statusId) {
      NodeAssert.ok(hasText(last, job.workerText));
      job.route.push("main-result");
      return { text: job.returned };
    }
    if (wake) {
      if (!tools.includes(readStatus)) {
        job.route.push("discover-status");
        return call(`project-status-search-${job.phase}`, "tool_search", { query: "task_status" });
      }
      job.route.push("status");
      return call(statusId, readStatus, { taskId: wake[1] });
    }
    if (last?.role === "tool" && last.tool_call_id === `project-start-${job.phase}`) {
      NodeAssert.ok(hasText(last, "childThreadId"), "Worker was not actually dispatched");
      job.route.push("replay-dispatch");
      return call(`project-replay-${job.phase}`, startWorker, dispatchArguments(job));
    }
    if (last?.role === "tool" && last.tool_call_id === `project-replay-${job.phase}`) {
      NodeAssert.ok(hasText(last, "childThreadId"), "Replayed dispatch lost its receipt");
      job.route.push("acknowledge");
      return { text: `Project Worker ${job.phase} dispatched.` };
    }
    if (last?.role === "tool" && last.tool_call_id === `project-search-${job.phase}`) {
      NodeAssert.ok(tools.includes(startWorker));
      NodeAssert.ok(projectId);
      job.route.push("dispatch");
      return call(`project-start-${job.phase}`, startWorker, dispatchArguments(job));
    }
    NodeAssert.ok(last?.role === "user" && hasText(last, job.prompt));
    job.route.push("discover-dispatch");
    return call(`project-search-${job.phase}`, "tool_search", { query: "exodus_start_worker" });
  }
  const replies = Array.from({ length: jobs.length * 10 }, () => {
    const chunks = [];
    return {
      chunks,
      beforeReply: async () => {
        const body = endpoint.requests.at(-1).body;
        const response = respond(body);
        if (jobs[2].toolRequests[0] === body) {
          // Freeze a real, admitted Worker at its model boundary while the human
          // downgrades the grant; the emitted tools must pass live admission later.
          downgradeReached.resolve();
          await releaseDowngrade.promise;
        }
        chunks.push(response);
      },
    };
  });
  const endpoint = await startEndpoint(...replies);
  return {
    baseUrl: endpoint.baseUrl,
    get requestCount() {
      return endpoint.requestCount;
    },
    workspace,
    seed,
    written,
    jobs,
    calls,
    downgradeReached: downgradeReached.promise,
    releaseDowngrade: () => releaseDowngrade.resolve(),
    setProject(id) {
      NodeAssert.equal(projectId, undefined);
      projectId = id;
    },
    [Symbol.asyncDispose]: () => {
      releaseDowngrade.resolve();
      return endpoint[Symbol.asyncDispose]();
    },
  };
}

function withDatabase(path, read) {
  const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function diskEvidence(endpoint, written) {
  NodeAssert.deepEqual(
    NodeFS.readdirSync(endpoint.workspace).sort(),
    written ? ["approved.txt", "seed.txt"] : ["seed.txt"],
  );
  for (const [name, contents] of [
    ["seed.txt", endpoint.seed],
    ...(written ? [["approved.txt", endpoint.written]] : []),
  ]) {
    const file = NodePath.join(endpoint.workspace, name);
    NodeAssert.ok(NodeFS.lstatSync(file).isFile());
    NodeAssert.deepEqual(NodeFS.readFileSync(file), Buffer.from(contents));
  }
}

function workerRows(databasePath, bot) {
  return withDatabase(databasePath, (db) =>
    db
      .prepare(
        `SELECT w.work_item_id AS id, origin.thread_id AS origin, w.project_id AS project, w.title,
       a.attempt_id AS attempt, a.child_thread_id AS child, a.phase, a.terminal_outcome AS outcome,
       a.result_source_id AS source, a.target_environment_id AS environment,
       b.kind, b.cwd, b.status, b.invalidation_reason AS reason
     FROM exodus_work_items w JOIN exodus_work_attempts a ON a.work_item_id=w.work_item_id
     JOIN exodus_execution_bindings b ON b.binding_id=a.binding_id
     LEFT JOIN exodus_execution_bindings origin ON origin.binding_id=w.origin_binding_id
     WHERE w.origin_conversation_id=? AND w.responsible_bot_id=? ORDER BY w.title, a.attempt_id`,
      )
      .all(bot.conversation, bot.id),
  );
}

function replyCount(databasePath, thread, text) {
  return withDatabase(
    databasePath,
    (db) =>
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM exodus_messages WHERE thread_id=? AND role='assistant' AND streaming=0 AND json_extract(payload_json, '$.text')=?",
        )
        .get(thread, text).n,
  );
}

export async function exerciseWorkerProject({
  app,
  bot,
  databasePath,
  endpoint,
  reopen,
  markStage,
  waitForProjection,
  withTimeout,
}) {
  let { page } = app;
  // Opening a segment or returning from a Worker can restore a scrolled viewport.
  // Only follow once the requested item is durable, then require the actual UI item.
  async function revealTimelineItem(item, stage) {
    const latest = button(page, "Return to latest").and(page.locator("button:enabled"));
    await item.or(latest).first().waitFor();
    if (!(await item.isVisible())) {
      markStage(stage);
      try {
        await latest.click({ timeout: 3_000 });
      } catch (error) {
        if (!(await item.isVisible())) throw error;
      }
    }
    await item.waitFor();
  }
  const { workspace } = endpoint;
  NodeFS.mkdirSync(workspace, { mode: 0o700 });
  NodeFS.writeFileSync(NodePath.join(workspace, "seed.txt"), endpoint.seed, {
    flag: "wx",
    mode: 0o600,
  });
  const projectName = NodePath.basename(workspace);
  let project = await registerProjectInSettings(page, workspace, markStage);
  let projectId;
  withDatabase(databasePath, (db) => {
    // Registration is a product operation; SQL only observes its durable identity.
    const row = db
      .prepare(
        "SELECT project_id AS id FROM exodus_projects WHERE workspace_root=? AND deleted_at IS NULL",
      )
      .get(workspace);
    NodeAssert.ok(row);
    projectId = row.id;
    endpoint.setProject(projectId);
  });
  async function openProjects() {
    await page.getByTestId("shell-cluster-settings").click();
    await page.locator('[data-slot="settings-nav-item"][data-section="projects"]').click();
    project = page
      .locator('[data-slot="project-folder-item"]')
      .filter({ has: page.getByText(workspace, { exact: true }) });
  }
  async function setAccess(access, revision) {
    markStage(`worker-project-grant-${revision}`);
    const expand = project.locator('[data-slot="project-folder-expand"]');
    if ((await expand.getAttribute("aria-expanded")) === "false") await expand.click();
    if (access === "revoked") {
      await button(project, "Remove access").click();
      await project.getByText("No Bots granted").waitFor();
    } else {
      const grant = project.getByRole("combobox", {
        name: `Grant ${bot.name} access to ${projectName}`,
        exact: true,
      });
      const label = access === "work" ? "Can work" : "Read only";
      await grant.click();
      await page.getByRole("option", { name: label, exact: true }).click();
      await grant.getByText(label, { exact: true }).waitFor();
    }
    withDatabase(databasePath, (db) => {
      const row = db
        .prepare(
          "SELECT status, access, revision FROM exodus_bot_project_grants WHERE bot_id=? AND project_id=?",
        )
        .get(bot.id, projectId);
      NodeAssert.deepEqual(
        { ...row },
        {
          status: access === "revoked" ? "revoked" : "active",
          access: access === "revoked" ? "read" : access,
          revision,
        },
      );
    });
    await button(page, "Back to workspace").click();
  }
  for (const [index, job] of endpoint.jobs.entries()) {
    if (index < 4 && index !== 2) {
      await setAccess(index === 1 ? "work" : index === 3 ? "revoked" : "read", index + 1);
    }
    if (index === 2) await button(page, "Back to workspace").click();
    if (job.phase === "revoked") {
      markStage("worker-project-new-segment-after-revocation");
      await page
        .getByText("This conversation segment is no longer valid.", { exact: true })
        .waitFor();
      NodeAssert.ok(await page.locator('[data-slot="composer-send-button"]:visible').isDisabled());
      // A projectless Main still depends on the project after receiving the Worker result.
      await page
        .locator('[data-slot="conversation-header-project"][data-projectless="true"]')
        .waitFor();
      const currentMain = () =>
        withDatabase(databasePath, (db) =>
          db
            .prepare(`SELECT c.binding_id AS id, b.status, b.project_id AS project
          FROM exodus_current_bindings c JOIN exodus_execution_bindings b ON b.binding_id=c.binding_id
          WHERE c.conversation_id=? AND c.bot_id=?`)
            .get(bot.conversation, bot.id),
        );
      const invalidated = currentMain();
      NodeAssert.equal(invalidated.status, "invalidated");
      await page.locator('[data-slot="conversation-header-menu"]:visible').click();
      await page.getByRole("menuitem", { name: "Open new segment without prior turns" }).click();
      // Wait for the new durable and projected destination before typing. A draft
      // created during the switch deliberately retains its old Main pointer version.
      markStage("worker-project-fresh-segment-ready");
      await waitForProjection(() => {
        const current = currentMain();
        return (
          current &&
          current.id !== invalidated.id &&
          current.status === "valid" &&
          current.project === null
        );
      });
      await page
        .getByText("This conversation segment is no longer valid.", { exact: true })
        .waitFor({ state: "hidden" });
      await page
        .locator('[data-slot="exodus-composer"][data-thread-status="ready"]:visible')
        .waitFor();
      NodeAssert.equal(await page.locator('[data-slot="composer-input"]:visible').inputValue(), "");
    }
    markStage(`worker-project-${job.phase}-dispatch`);
    await page.locator('[data-slot="composer-input"]:visible').fill(job.prompt);
    await page.locator('[data-slot="composer-send-button"]:visible').click();
    markStage(`worker-project-${job.phase}-admission`);
    await waitForProjection(() =>
      workerRows(databasePath, bot).some((row) => row.title === job.title),
    );
    markStage(`worker-project-${job.phase}-card`);
    const card = button(page, `Open Worker: ${job.title}`);
    await revealTimelineItem(card, `worker-project-${job.phase}-latest-card`);
    await card.click();
    const view = page.locator('[data-slot="worker-view"]:visible');
    if (index === 2) {
      markStage("worker-project-live-downgrade");
      await withTimeout(
        endpoint.downgradeReached,
        "Project Worker never reached live downgrade gate",
      );
      await button(view.locator('[data-slot="worker-view-header"]'), "Back to origin").click();
      await openProjects();
      await setAccess("read", 3);
      endpoint.releaseDowngrade();
      await button(page, `Open Worker: ${job.title}`).click();
    }
    const result = view
      .locator('[data-slot="worker-result-prose"]')
      .getByText(job.workerText, { exact: true });
    const pending = view.locator('[data-slot="worker-approval-card"][data-status="awaiting_user"]');
    if (job.phase === "downgrade") {
      diskEvidence(endpoint, true);
      // This Worker was admitted with an active work grant, then downgraded.
      // Its frozen tools still require the live project decision for each write/command.
      await declineProjectOperations({
        cards: pending,
        declineLabel: "Deny",
        workspace,
        databasePath,
        bot,
        phase: job.phase,
        calls: endpoint.calls(job),
        markStage,
      });
    } else if (job.phase === "work") {
      markStage("worker-project-work-approval");
      const request = pending.filter({ hasText: "approved.txt" });
      await request.waitFor();
      diskEvidence(endpoint, false);
      await button(request, "Approve").click();
      await request.waitFor({ state: "hidden" });
    }
    markStage(`worker-project-${job.phase}-result`);
    await result.waitFor();
    NodeAssert.equal(await pending.count(), 0);
    if (job.phase === "read") {
      // A Worker admitted with read-only access must not be offered write or shell
      // tools or create a request to widen its own frozen ceiling. The deliberate
      // fixture probes remain in the model response; witness denial below.
      markStage("worker-project-read-no-escalation");
      await declineProjectOperations({
        cards: pending,
        declineLabel: "Deny",
        workspace,
        databasePath,
        bot,
        phase: job.phase,
        calls: [],
        markStage,
      });
      diskEvidence(endpoint, false);
    }
    markStage(`worker-project-${job.phase}-back-to-origin`);
    await button(view.locator('[data-slot="worker-view-header"]'), "Back to origin").click();
    markStage(`worker-project-${job.phase}-main-commit`);
    const origin = workerRows(databasePath, bot).find((item) => item.title === job.title)?.origin;
    NodeAssert.ok(origin);
    await waitForProjection(() => replyCount(databasePath, origin, job.returned));
    markStage(`worker-project-${job.phase}-main-reply`);
    const response = page
      .locator('[data-slot="conversation-timeline-message"]')
      .getByText(job.returned, { exact: true });
    await revealTimelineItem(response, `worker-project-${job.phase}-return-to-latest`);
    markStage(`worker-project-${job.phase}-evidence`);
    NodeAssert.equal(job.toolRequests.length, 2);
    const [initial, followup] = job.toolRequests;
    if (job.phase === "read") {
      const names = initial.tools.map(({ function: spec }) => spec?.name);
      for (const forbidden of ["write", "edit", "bash", "powershell"]) {
        NodeAssert.ok(!names.includes(forbidden), `Read-only Worker advertised ${forbidden}`);
      }
    }
    for (const tool of endpoint.calls(job)) {
      const results = followup.messages.filter(
        (message) => message.role === "tool" && message.tool_call_id === tool.id,
      );
      NodeAssert.equal(results.length, 1);
      const content = JSON.stringify(results[0].content);
      const advertised = initial.tools.some(({ function: spec }) => spec?.name === tool.name);
      if (job.phase === "work") {
        NodeAssert.equal(advertised, true);
        NodeAssert.ok(content.includes("Successfully wrote to"));
      } else if (tool.name === "read" && index < 3) {
        NodeAssert.equal(advertised, true);
        NodeAssert.ok(content.includes(endpoint.seed.trim()));
      } else {
        if (job.phase === "read") {
          NodeAssert.equal(advertised, false);
          NodeAssert.match(
            content,
            /outside the Pi tool ceiling|Tool ['"]?(write|bash)['"]? not found/i,
          );
        } else if (index < 3) {
          NodeAssert.match(content, /Project access was declined or is no longer available\./);
        } else if (/Tool ['"]?(read|write|bash)['"]? not found/i.test(content))
          NodeAssert.equal(advertised, false);
        else
          NodeAssert.match(
            content,
            /Project access was declined or is no longer available\.|outside the Pi tool ceiling|Project file access was denied by Exodus|Exodus refused the bash operation/,
          );
        NodeAssert.ok(!content.includes(endpoint.seed.trim()));
        NodeAssert.ok(!content.includes(endpoint.written.trim()));
      }
    }
    diskEvidence(endpoint, index >= 1);
    const rows = workerRows(databasePath, bot);
    NodeAssert.equal(rows.length, index + 1, "No duplicate or replayed attempts");
    const row = rows.find((candidate) => candidate.title === job.title);
    NodeAssert.ok(row);
    NodeAssert.equal(row.origin, origin);
    NodeAssert.equal(row.project, index < 3 ? projectId : null);
    NodeAssert.equal(row.kind, "ephemeral_worker");
    NodeAssert.equal(row.phase, "result_committed");
    NodeAssert.equal(row.outcome, "completed");
    NodeAssert.equal(row.environment, "local");
    NodeAssert.ok(row.source);
    if (index === 1)
      withDatabase(databasePath, (db) => {
        const approvals = db
          .prepare(
            `SELECT status, json_extract(payload_json, '$.decision') AS decision,
           json_extract(payload_json, '$.answeredBy.kind') AS actor
         FROM exodus_runtime_interactions WHERE thread_id=?`,
          )
          .all(row.child);
        NodeAssert.equal(
          approvals.length,
          1,
          "The successful write needs one human approval receipt",
        );
        NodeAssert.deepEqual(
          { ...approvals[0] },
          { status: "resolved", decision: "accept", actor: "user" },
        );
      });
    NodeAssert.equal(NodePath.isAbsolute(row.cwd), true);
    NodeAssert.equal(
      NodePath.relative(NodeFS.realpathSync(NodePath.dirname(workspace)), row.cwd).startsWith(".."),
      false,
    );
    if (index < 3) NodeAssert.equal(row.cwd, workspace);
    else {
      NodeAssert.notEqual(row.cwd, workspace);
      NodeAssert.deepEqual(
        NodeFS.readdirSync(row.cwd),
        [],
        "Denied absolute probes must not write scratch either",
      );
    }
    NodeAssert.equal(replyCount(databasePath, row.child, job.workerText), 1);
    NodeAssert.equal(replyCount(databasePath, row.origin, job.returned), 1);
    for (const phase of [
      "discover-dispatch",
      "dispatch",
      "replay-dispatch",
      "acknowledge",
      "worker-tools",
      "worker-results",
      "status",
      "main-result",
    ])
      NodeAssert.equal(job.route.filter((entry) => entry === phase).length, 1, phase);
    if (index === 3) {
      const projectRows = rows.filter((candidate) => candidate.project === projectId);
      NodeAssert.equal(projectRows.length, 3);
      for (const binding of projectRows) {
        NodeAssert.equal(binding.status, "invalidated");
        NodeAssert.equal(binding.reason, "grant_revoked");
      }
      const count = endpoint.requestCount;
      markStage("worker-project-restart-no-replay");
      ({ page } = await reopen());
      await page
        .locator('[data-slot="conversation-timeline-message"]')
        .getByText(job.returned, { exact: true })
        .waitFor();
      NodeAssert.deepEqual(workerRows(databasePath, bot), rows);
      NodeAssert.equal(endpoint.requestCount, count);
      withDatabase(databasePath, (db) => {
        const grant = db
          .prepare(
            "SELECT status, access, revision FROM exodus_bot_project_grants WHERE bot_id=? AND project_id=?",
          )
          .get(bot.id, projectId);
        NodeAssert.deepEqual({ ...grant }, { status: "revoked", access: "read", revision: 4 });
      });
      diskEvidence(endpoint, true);
    } else if (index < 3) await openProjects();
  }
  NodeAssert.equal(
    endpoint.requestCount,
    endpoint.jobs.reduce(
      (n, job) => n + 8 + job.route.filter((entry) => entry === "discover-status").length,
      0,
    ),
  );
  console.log(
    "PASS: project Workers exercised read, human-approved write, downgrade and revoked absolute-path denial; restart preserved attempts and bytes without replay.",
  );
}
