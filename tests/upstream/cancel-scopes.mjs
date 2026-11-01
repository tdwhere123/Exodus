#!/usr/bin/env node
/**
 * Cancel scopes — foreground / work-item / background; each path: negative then positive.
 * Hang tools respect context.abortSignal so abort/abortTask can complete.
 * 对应检查项：P06
 */
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineExtension,
  defineTask,
  defineTool,
  LiveDoc,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import {
  assert,
  bumpCounter,
  context,
  log,
  openStack,
  shortWorkDir,
  verdict,
  waitForFile,
  waitUntilAborted,
} from "./lib.mjs";

const Anchor = defineTask({
  name: "app.cancel-anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_t, runtime, ctx) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx),
  },
  abort: (_t, runtime, ctx) =>
    runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx),
});

function makeRegistry(counterPath) {
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "cancel",
      tasks: [Anchor],
      tools: [
        defineTool({
          name: "hang",
          description: "hang until aborted",
          parameters: Type.Object({}),
          replay: "unsafe",
          execute: async (_args, _api, toolCtx) => {
            await bumpCounter(counterPath);
            await writeFile(counterPath + ".started", "1");
            await waitUntilAborted(toolCtx);
            return { output: [{ type: "text", text: "should-not" }] };
          },
        }),
      ],
    }),
  );
  return registry;
}

async function foregroundScope(dir) {
  const counter = join(dir, "fg-counter");
  const { harness, root } = await openStack(join(dir, "fg.sqlite"), {
    registry: makeRegistry(counter),
    responses: [
      fauxAssistantMessage([fauxToolCall("hang", {}, { id: "fg1" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("after")]),
    ],
  });
  const sub = await root.submit({ type: "input", content: "hang", requestId: "fg-1" }, context);
  await waitForFile(counter + ".started");
  const liveBefore = await harness.snapshot(LiveDoc, root.id, context);
  log({ phase: "fg-neg-running", run: !!liveBefore?.run, tools: liveBefore?.tools?.map((t) => t.status) });
  assert(liveBefore?.run !== undefined, "fg neg: run active");
  assert((liveBefore?.tools ?? []).some((t) => t.status === "running"), "fg neg: tool running");

  await root.abort(context);
  const liveAfter = await harness.snapshot(LiveDoc, root.id, context);
  const settled = await sub.wait(context);
  const page = await root.entries({}, 50, undefined, context);
  const tool = page.items.find((e) => ToolResultEntry.is(e))?.model?.[0];
  log({ phase: "fg-pos-aborted", run: liveAfter?.run, settledStatus: settled.status, toolIsError: tool?.isError });
  assert(liveAfter?.run === undefined, "fg pos: run cleared");
  await harness.close(context);
  return { ok: true, settledStatus: settled.status, toolIsError: !!tool?.isError };
}

async function workItemScope(dir) {
  const counter = join(dir, "wi-counter");
  const { harness, root } = await openStack(join(dir, "wi.sqlite"), {
    registry: makeRegistry(counter),
    responses: [
      fauxAssistantMessage([fauxToolCall("hang", {}, { id: "wi1" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("after")]),
    ],
  });
  const sub = await root.submit({ type: "input", content: "hang", requestId: "wi-1" }, context);
  await waitForFile(counter + ".started");
  const insp = await harness.inspect(context);
  const toolTask = insp.tasks.find((t) => t.record.kind === "pi.tool");
  assert(toolTask, "wi: tool task");
  log({ phase: "wi-neg-before", id: toolTask.record.id, status: toolTask.record.state.status });
  assert(toolTask.record.state.status === "running", "wi neg: running");

  const marked = await harness.abortTask(toolTask.record.id, context);
  await root.waitForIdle(context);
  const settled = await sub.wait(context);
  log({ phase: "wi-pos-abortTask", marked, settledStatus: settled.status });
  assert(marked === "marked" || marked === "terminal", "wi pos: abortTask ack");
  await harness.close(context);
  return { ok: true, marked, settledStatus: settled.status };
}

async function backgroundScope(dir) {
  const counter = join(dir, "bg-counter");
  const { harness, root, faux } = await openStack(join(dir, "bg.sqlite"), {
    registry: makeRegistry(counter),
    responses: [fauxAssistantMessage([fauxText("parent")])],
  });

  const ids = await root.commit(async (tx) => {
    const anchor = await tx.createTask(Anchor, null, {
      ownership: { kind: "conversation" },
      background: true,
    });
    const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
    return { anchor, childId: child.id };
  }, context);

  const child = await harness.conversation(ids.childId, context);
  assert(child, "child handle");
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("hang", {}, { id: "bg1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("child-after")]),
  ]);
  await child.submit({ type: "input", content: "hang", requestId: "bg-child-1" }, context);
  await waitForFile(counter + ".started");
  assert((await harness.snapshot(LiveDoc, ids.childId, context))?.run !== undefined, "bg setup running");

  await root.abort(context);
  await new Promise((r) => setTimeout(r, 60));
  const afterPlain = await harness.snapshot(LiveDoc, ids.childId, context);
  log({ phase: "bg-neg-plain-abort", childRun: !!afterPlain?.run, tools: afterPlain?.tools?.map((t) => t.status) });
  assert(afterPlain?.run !== undefined, "bg neg: plain abort must leave background child running");

  await root.abort(context, { background: true });
  await new Promise((r) => setTimeout(r, 80));
  const afterBg = await harness.snapshot(LiveDoc, ids.childId, context);
  log({ phase: "bg-pos-background-abort", childRun: afterBg?.run });
  assert(afterBg?.run === undefined, "bg pos: background abort stops child");

  await harness.close(context);
  return { ok: true, childId: ids.childId };
}

const dir = await shortWorkDir("cancel-");
try {
  const foreground = await foregroundScope(dir);
  const workItem = await workItemScope(dir);
  const background = await backgroundScope(dir);
  verdict(true, { case: "cancel-scopes", foreground, workItem, background });
} catch (err) {
  console.error(err);
  verdict(false, { case: "cancel-scopes", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
