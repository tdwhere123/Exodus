#!/usr/bin/env node
/**
 * Background worker / anchor: owned child lifecycle and reporter idempotency.
 * 1) Neg detectability: non-background owned child stops on parent abort
 * 2) Pos: background owned child continues after parent abort; no UI/view
 * 3) Pos: reporter requestId → reopen does not double-post report
 * 对应检查项：P05
 */
import { writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  AssistantEntry,
  createRegistry,
  defineDoc,
  defineExtension,
  defineTask,
  defineTool,
  LiveDoc,
  UserEntry,
} from "@earendil-works/pi-durable";
import {
  assert,
  bumpCounter,
  context,
  log,
  openStack,
  runChild,
  shortWorkDir,
  verdict,
  waitForFile,
  waitUntilAborted,
} from "./lib.mjs";

const self = fileURLToPath(import.meta.url);
const mode = process.argv[2] ?? "main";

const Subagents = defineDoc({
  kind: "app.bg-subagents",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ reportPosts: 0 }),
  checkpointWhen: () => false,
});

const Anchor = defineTask({
  name: "app.bg-anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_t, runtime, ctx) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
  },
  abort: (_t, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

const Reporter = defineTask({
  name: "app.bg-reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (reporter, runtime, taskContext) => {
      const { conversationId, message } = reporter.input;
      const subagent = await runtime.conversation(conversationId, taskContext);
      const submission = await subagent.submit(
        { type: "input", content: message, requestId: `bg-sub:${reporter.id}` },
        taskContext,
      );
      const settled = await submission.wait(taskContext);
      await runtime.commit(async (tx) => {
        let report = "empty";
        if (settled.status === "unanswered") report = `failed:${settled.reason}`;
        else if (settled.type === "input") {
          const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0];
          report = (answer?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join("");
        }
        return { status: "running", checkpoint: { phase: "report", report } };
      }, taskContext);
    },
    report: async (reporter, runtime, taskContext) => {
      const report = reporter.state.checkpoint.report;
      if (report !== undefined) {
        const main = await runtime.conversation(runtime.conversationId, taskContext);
        await main.submit(
          {
            type: "input",
            content: `[report] ${report}`,
            whenBusy: "followUp",
            requestId: `bg-rep:${reporter.id}`,
          },
          taskContext,
        );
        await runtime.commit(async (tx) => {
          (await tx.doc(Subagents, runtime.conversationId)).reportPosts += 1;
          return { status: "terminal", outcome: { status: "completed", result: null } };
        }, taskContext);
        return;
      }
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), taskContext);
    },
  },
  abort: (_t, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

function hangTool(counterPath) {
  return defineTool({
    name: "hang",
    description: "hang until aborted",
    parameters: Type.Object({}),
    replay: "unsafe",
    execute: async (_a, _api, toolCtx) => {
      await bumpCounter(counterPath);
      await writeFile(counterPath + ".started", "1");
      await waitUntilAborted(toolCtx);
      return { output: [{ type: "text", text: "ended" }] };
    },
  });
}

function makeRegistry(counterPath) {
  const registry = createRegistry();
  registry.install(defineExtension({ name: "bg-worker", tasks: [Anchor, Reporter], tools: [hangTool(counterPath)] }));
  return registry;
}

async function negativeNonBackgroundStops(dir) {
  const counter = join(dir, "neg-counter");
  const { harness, root, faux } = await openStack(join(dir, "neg.sqlite"), {
    registry: makeRegistry(counter),
    responses: [fauxAssistantMessage([fauxText("p")])],
  });
  const childId = await root.commit(async (tx) => {
    const owner = await tx.createTask(Anchor, null, { ownership: { kind: "conversation" }, background: false });
    return (await tx.createConversation({ ownership: { kind: "task", taskId: owner } })).id;
  }, context);
  const child = await harness.conversation(childId, context);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("hang", {}, { id: "n1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("n")]),
  ]);
  await child.submit({ type: "input", content: "hang", requestId: "neg-1" }, context);
  await waitForFile(counter + ".started");
  await root.abort(context);
  await new Promise((r) => setTimeout(r, 80));
  const after = await harness.snapshot(LiveDoc, childId, context);
  log({ phase: "bg-neg-nonbg-stopped", childRun: after?.run ?? null });
  assert(after?.run === undefined, "neg: non-background child stops on parent abort");
  await harness.close(context);
  return { ok: true };
}

async function positiveBackgroundContinues(dir) {
  const counter = join(dir, "pos-counter");
  const { harness, root, faux } = await openStack(join(dir, "pos.sqlite"), {
    registry: makeRegistry(counter),
    responses: [fauxAssistantMessage([fauxText("p")])],
  });
  // No viewState / watchEvents — UI not involved.
  const childId = await root.commit(async (tx) => {
    const anchor = await tx.createTask(Anchor, null, { ownership: { kind: "conversation" }, background: true });
    return (await tx.createConversation({ ownership: { kind: "task", taskId: anchor } })).id;
  }, context);
  const child = await harness.conversation(childId, context);
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("hang", {}, { id: "p1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("p")]),
  ]);
  await child.submit({ type: "input", content: "hang", requestId: "pos-1" }, context);
  await waitForFile(counter + ".started");
  await root.abort(context);
  await new Promise((r) => setTimeout(r, 80));
  const after = await harness.snapshot(LiveDoc, childId, context);
  log({ phase: "bg-pos-continues-no-ui", childRun: !!after?.run, tools: after?.tools?.map((t) => t.status) });
  assert(after?.run !== undefined, "background child continues after parent abort without UI");
  await root.abort(context, { background: true });
  await harness.close(context);
  return { ok: true, childId };
}

if (mode === "reporter-writer") {
  const dir = process.argv[3];
  const counter = join(dir, "rep-counter");
  // Preload responses: child answer is immediate text (no hang) so reporter reaches report phase quickly.
  // We gate the report phase with a side file check inside a custom approach:
  // Instead crash after reportPosts would have been written? Better: crash after deliver checkpoint saved but
  // before report commit — use hang in report by writing a sync flag the parent watches, then exit.
  const { harness, root, faux } = await openStack(join(dir, "rep.sqlite"), {
    registry: makeRegistry(counter),
    responses: [
      fauxAssistantMessage([fauxText("child-answer-unique")]),
      fauxAssistantMessage([fauxText("parent-noted")]),
    ],
  });
  const childId = await root.commit(async (tx) => {
    const anchor = await tx.createTask(Anchor, null, { ownership: { kind: "conversation" }, background: true });
    return (await tx.createConversation({ ownership: { kind: "task", taskId: anchor } })).id;
  }, context);

  const reporterId = await root.commit(async (tx) => {
    return tx.createTask(
      Reporter,
      { conversationId: childId, message: "summarize" },
      { ownership: { kind: "conversation" }, background: true },
    );
  }, context);

  harness.resume();
  // Wait until reportPosts becomes 1 OR reporter terminal — then we will test second reopen.
  // For crash mid-flight: poll inspect until reporter in report phase, then exit before it finishes?
  for (let i = 0; i < 200; i++) {
    const doc = await harness.snapshot(Subagents, root.id, context);
    const task = await harness.getTask(reporterId, context);
    if (task?.state?.status === "running" && task.state.checkpoint?.phase === "report") {
      await writeFile(join(dir, "meta.json"), JSON.stringify({ rootId: root.id, childId, reporterId, phase: "report" }));
      process.exit(0); // crash in report phase before/during submit+increment
    }
    if (doc?.reportPosts >= 1) {
      await writeFile(join(dir, "meta.json"), JSON.stringify({ rootId: root.id, childId, reporterId, phase: "done-early" }));
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  await writeFile(join(dir, "meta.json"), JSON.stringify({ rootId: root.id, childId, reporterId, phase: "timeout" }));
  process.exit(1);
}

async function positiveNoDuplicateReport(dir) {
  await runChild(self, ["reporter-writer", dir]);
  const meta = JSON.parse(await readFile(join(dir, "meta.json"), "utf8"));
  log({ phase: "bg-writer-meta", meta });
  assert(meta.phase === "report" || meta.phase === "done-early", `unexpected writer phase ${meta.phase}`);

  const counter = join(dir, "rep-counter");
  const { harness, root } = await openStack(join(dir, "rep.sqlite"), {
    registry: makeRegistry(counter),
    responses: [
      fauxAssistantMessage([fauxText("parent-noted")]),
      fauxAssistantMessage([fauxText("parent-noted-2")]),
      fauxAssistantMessage([fauxText("noop")]),
    ],
  });
  harness.resume();
  await harness.waitForTask(meta.reporterId, context);
  await root.waitForIdle(context);
  const doc1 = await harness.snapshot(Subagents, root.id, context);
  log({ phase: "bg-after-reopen", doc: doc1 });
  assert(doc1?.reportPosts === 1, `reportPosts===1 after reopen, got ${doc1?.reportPosts}`);

  await harness.close(context);

  const second = await openStack(join(dir, "rep.sqlite"), {
    registry: makeRegistry(counter),
    responses: [fauxAssistantMessage([fauxText("noop")])],
  });
  second.harness.resume();
  await second.harness.waitForTask(meta.reporterId, context).catch(() => {});
  await second.root.waitForIdle(context);
  // Re-submit same report requestId must not create another post; doc counter stays 1.
  // Also try explicit resubmit of same requestId:
  const again = await second.root.submit(
    {
      type: "input",
      content: `[report] child-answer-unique`,
      whenBusy: "followUp",
      requestId: `bg-rep:${meta.reporterId}`,
    },
    context,
  );
  await again.wait(context);
  const doc2 = await second.harness.snapshot(Subagents, root.id, context);
  const page = await second.root.entries({}, 100, undefined, context);
  const reports = page.items.filter(
    (e) => UserEntry.is(e) && String(e.model?.[0]?.content ?? "").includes("[report]"),
  );
  log({ phase: "bg-second-reopen", doc: doc2, reportEntries: reports.length });
  assert(doc2?.reportPosts === 1, "reportPosts must stay 1 across second reopen");
  assert(reports.length === 1, `exactly one [report] user entry, got ${reports.length}`);
  await second.harness.close(context);
  return { ok: true, reportPosts: doc2.reportPosts, reportEntries: reports.length, writerPhase: meta.phase };
}

const dir = await shortWorkDir("bg-anchor-");
try {
  const neg = await negativeNonBackgroundStops(dir);
  const cont = await positiveBackgroundContinues(dir);
  const nodup = await positiveNoDuplicateReport(dir);
  verdict(true, {
    case: "background-worker-anchor",
    negativeNonBackgroundStops: neg,
    backgroundContinuesNoUI: cont,
    noDuplicateReport: nodup,
  });
} catch (err) {
  console.error(err);
  verdict(false, { case: "background-worker-anchor", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
