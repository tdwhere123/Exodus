#!/usr/bin/env node
/**
 * Multi-conversation isolation: config/history/execution do not mix.
 * 对应检查项：P04
 */
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Type } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  createRegistry,
  defineDoc,
  defineExtension,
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
  shortWorkDir,
  verdict,
  waitForFile,
  waitUntilAborted,
} from "./lib.mjs";

const Marker = defineDoc({
  kind: "app.notes-marker",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ who: "" }),
  checkpointWhen: () => false,
});

const dir = await shortWorkDir("isol-");
const counter = join(dir, "hang");
try {
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "isolation",
      tools: [
        defineTool({
          name: "hang",
          description: "hang",
          parameters: Type.Object({}),
          replay: "unsafe",
          execute: async (_a, _api, ctx) => {
            await bumpCounter(counter);
            await writeFile(counter + ".started", "1");
            await waitUntilAborted(ctx);
            return { output: [{ type: "text", text: "done" }] };
          },
        }),
      ],
    }),
  );

  const { harness, root, faux } = await openStack(join(dir, "s.sqlite"), {
    registry,
    responses: [fauxAssistantMessage([fauxText("boot")])],
  });

  const a = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } },
    context,
  );
  const b = await harness.createConversation(
    { ownership: { kind: "ownerless" }, agent: { model: { provider: "faux", modelId: "faux-1" } } },
    context,
  );

  await a.configure({ instructions: "agent-A-only", cwd: "/tmp/a" }, context);
  await b.configure({ instructions: "agent-B-only", cwd: "/tmp/b" }, context);
  await a.commit(async (tx) => {
    (await tx.doc(Marker, a.id)).who = "A";
  }, context);
  await b.commit(async (tx) => {
    (await tx.doc(Marker, b.id)).who = "B";
  }, context);

  // Ensure tools visible
  log({ phase: "isolation-tools", a: (await a.agent(context)).tools.map((t) => t.name), b: (await b.agent(context)).tools.map((t) => t.name) });

  faux.setResponses([fauxAssistantMessage([fauxText("reply-A")])]);
  await (await a.submit({ type: "input", content: "hello-A", requestId: "a1" }, context)).wait(context);
  faux.setResponses([fauxAssistantMessage([fauxText("reply-B")])]);
  await (await b.submit({ type: "input", content: "hello-B", requestId: "b1" }, context)).wait(context);

  const markA = await harness.snapshot(Marker, a.id, context);
  const markB = await harness.snapshot(Marker, b.id, context);
  const agentA = await a.agent(context);
  const agentB = await b.agent(context);
  const usersA = (await a.entries({}, 50, undefined, context)).items.filter((e) => UserEntry.is(e)).map((e) => e.model?.[0]?.content);
  const usersB = (await b.entries({}, 50, undefined, context)).items.filter((e) => UserEntry.is(e)).map((e) => e.model?.[0]?.content);
  const cross = markA?.who === "B" || markB?.who === "A" || usersA.includes("hello-B") || usersB.includes("hello-A");
  log({ phase: "isolation-check", ids: { a: a.id, b: b.id }, marks: { markA, markB }, usersA, usersB, crossWouldBe: cross, instructions: { a: agentA.instructions, b: agentB.instructions } });
  assert(!cross, "no cross");
  assert(markA?.who === "A" && markB?.who === "B", "docs");
  assert(agentA.instructions === "agent-A-only" && agentB.instructions === "agent-B-only", "config");
  assert(usersA.includes("hello-A") && !usersA.includes("hello-B"), "hist A");
  assert(usersB.includes("hello-B") && !usersB.includes("hello-A"), "hist B");

  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("hang", {}, { id: "h1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("after")]),
  ]);
  await a.submit({ type: "input", content: "hang-A", requestId: "a-hang" }, context);
  await waitForFile(counter + ".started", { tries: 200, ms: 25 });
  const liveA = await harness.snapshot(LiveDoc, a.id, context);
  const liveB = await harness.snapshot(LiveDoc, b.id, context);
  log({ phase: "isolation-exec", aRun: !!liveA?.run, bRun: !!liveB?.run, aTools: liveA?.tools?.map((t) => t.status) });
  assert(liveA?.run !== undefined, "A executing");
  assert(liveB?.run === undefined, "B idle while A executes");

  await a.abort(context);
  await harness.close(context);
  verdict(true, {
    case: "conversation-isolation",
    ids: { a: a.id, b: b.id },
    marks: { markA, markB },
    instructions: { a: agentA.instructions, b: agentB.instructions },
  });
} catch (err) {
  console.error(err);
  verdict(false, { case: "conversation-isolation", error: String(err?.stack || err) });
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
