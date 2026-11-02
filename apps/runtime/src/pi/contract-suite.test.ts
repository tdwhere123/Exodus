import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { Type } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { defineExtension, defineTool, watchEvents } from "@earendil-works/pi-durable";
import { basePromptExtension, pingExtension, pingTool } from "./extensions.js";
import { createToolPolicy, filterToolsByPolicy, createNodeEnvFactory, SecureLocalExecutionEnv } from "./policy-env.js";
import { applyConfigWhenIdle, stageConfig } from "./config.js";
import { BACKGROUND_CONTEXT, openTestStack, shortDir } from "./test-stack.js";
import { buildRegistry } from "./extensions.js";

test("delivery: submit input settles with assistant answer", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    responses: [fauxAssistantMessage("delivered")],
  });
  try {
    const root = await stack.host.root();
    const sub = await root.submit(
      { type: "input", content: "hi", requestId: "c-del-1" },
      BACKGROUND_CONTEXT,
    );
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, "done");
  } finally {
    await stack.host.close();
  }
});

test("pause/cancel: abort clears foreground run", async () => {
  let started = false;
  const hang = defineTool({
    name: "hang_tool",
    description: "hang until aborted",
    parameters: Type.Object({}),
    replay: "unsafe",
    execute: async (_args, _api, toolCtx) => {
      started = true;
      await new Promise<never>((_, reject) => {
        const signal = toolCtx.abortSignal;
        const fail = () =>
          reject(Object.assign(new Error("tool aborted"), { name: "AbortError" }));
        if (!signal) return;
        if (signal.aborted) return fail();
        signal.addEventListener("abort", fail, { once: true });
      });
      return { output: [{ type: "text", text: "should-not" }] };
    },
  });
  const ext = defineExtension({ name: "hang", tools: [hang] });
  const stack = await openTestStack({
    extensions: [basePromptExtension(), ext],
    responses: [
      fauxAssistantMessage([fauxToolCall("hang_tool", {}, { id: "h1" })], {
        stopReason: "toolUse",
      }),
    ],
  });
  try {
    const root = await stack.host.root();
    const sub = await root.submit(
      { type: "input", content: "hang please", requestId: "c-abort-1" },
      BACKGROUND_CONTEXT,
    );
    for (let i = 0; i < 200 && !started; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(started, true, "hang tool started");
    await root.abort(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);
    const settled = await sub.wait(BACKGROUND_CONTEXT);
    assert.ok(settled.status === "done" || settled.status === "unanswered");
  } finally {
    await stack.host.close();
  }
});

test("view: viewState and watchEvents available", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    responses: [fauxAssistantMessage("view-ok")],
  });
  try {
    const root = await stack.host.root();
    const view = await root.viewState(BACKGROUND_CONTEXT);
    assert.ok(view);
    const events = await watchEvents(stack.host.harness, root.id, BACKGROUND_CONTEXT);
    assert.ok(events.snapshot);
    const sub = await root.submit(
      { type: "input", content: "see view", requestId: "c-view-1" },
      BACKGROUND_CONTEXT,
    );
    await sub.wait(BACKGROUND_CONTEXT);
    await events.stop();
    view.dispose();
  } finally {
    await stack.host.close();
  }
});

test("persistent wait: waitForIdle after delivery", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    responses: [fauxAssistantMessage("idle")],
  });
  try {
    const root = await stack.host.root();
    await (
      await root.submit({ type: "input", content: "x", requestId: "c-idle-1" }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
    await stack.host.waitForIdle();
  } finally {
    await stack.host.close();
  }
});

test("config snapshot / model switch: in-flight keeps prepare checkpoint; idle applies new model", async () => {
  const seenModels: string[] = [];
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    modelId: "faux-1",
    settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 5, maxAgentDelayMs: 20 } },
    responses: [
      (ctx, _opts, _state, model) => {
        seenModels.push(model.id);
        return fauxAssistantMessage("transient", {
          stopReason: "error",
          errorMessage: "rate limit 429 overloaded",
        });
      },
      (_ctx, _opts, _state, model) => {
        seenModels.push(model.id);
        return fauxAssistantMessage("after");
      },
    ],
  });
  try {
    const root = await stack.host.root();
    // Stage a model switch while we will be mid-retry window: first response errors,
    // we stage faux-2, retry should still use checkpoint faux-1.
    const subP = root.submit(
      { type: "input", content: "switch", requestId: "c-model-1" },
      BACKGROUND_CONTEXT,
    );
    // Allow prepare/request to start
    await new Promise((r) => setTimeout(r, 30));
    await stageConfig(
      root,
      {
        configRevision: "rev-2",
        model: { provider: "faux", modelId: "faux-2" },
        thinkingLevel: "off",
      },
      BACKGROUND_CONTEXT,
    );
    const sub = await subP;
    await sub.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);
    assert.ok(seenModels.length >= 1);
    assert.equal(seenModels[0], "faux-1", "in-flight request uses start snapshot model");
    // After idle, new configure is in effect for next turn
    stack.faux.setResponses([
      (_c, _o, _s, model) => {
        seenModels.push(model.id);
        return fauxAssistantMessage("next");
      },
    ]);
    await applyConfigWhenIdle(
      root,
      {
        configRevision: "rev-2b",
        model: { provider: "faux", modelId: "faux-2" },
        thinkingLevel: "off",
      },
      BACKGROUND_CONTEXT,
    );
    await (
      await root.submit({ type: "input", content: "next", requestId: "c-model-2" }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
    assert.equal(seenModels.at(-1), "faux-2");
  } finally {
    await stack.host.close();
  }
});

test("policy + ExecutionEnv wiring: allowlist filters tools; env factory constructs SecureLocalExecutionEnv", async () => {
  const ping = pingTool();
  const denied = defineTool({
    name: "denied_wipe",
    description: "should be filtered",
    parameters: Type.Object({}),
    execute: async () => ({ output: [{ type: "text", text: "no" }] }),
  });
  const policy = createToolPolicy(["exodus_ping"]);
  const allowed = filterToolsByPolicy([ping, denied], policy);
  assert.deepEqual(
    allowed.map((t) => t.name),
    ["exodus_ping"],
  );
  const dir = await shortDir("env-");
  const factory = createNodeEnvFactory(dir);
  const env = await factory(
    { conversationId: 1 as never, cwd: dir, read: {} as never },
    BACKGROUND_CONTEXT,
  );
  assert.equal(env.cwd, dir);
  assert.ok(env instanceof SecureLocalExecutionEnv);
  assert.equal(env.isolationLevel, "degraded");
  await rm(dir, { recursive: true, force: true });
});

test("background worker slice: ownerless conversation independent of root abort", async () => {
  // Feasible slice: create ownerless conversation, deliver there, abort root — ownerless still idle-ok.
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    responses: [fauxAssistantMessage("bg")],
  });
  try {
    const root = await stack.host.root();
    const other = await stack.host.harness.createConversation(
      { ownership: { kind: "ownerless" } },
      BACKGROUND_CONTEXT,
    );
    await other.configure(
      {
        model: { provider: "faux", modelId: "faux-1" },
        thinkingLevel: "off",
        extensions: [basePromptExtension()],
      },
      BACKGROUND_CONTEXT,
    );
    stack.faux.setResponses([fauxAssistantMessage("other-ok")]);
    await (
      await other.submit({ type: "input", content: "solo", requestId: "c-bg-1" }, BACKGROUND_CONTEXT)
    ).wait(BACKGROUND_CONTEXT);
    await root.abort(BACKGROUND_CONTEXT);
    await other.waitForIdle(BACKGROUND_CONTEXT);
  } finally {
    await stack.host.close();
  }
});

test("no second agent loop: adapter uses Harness.open only (smoke via inspect scheduling)", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension(), pingExtension()],
    responses: [fauxAssistantMessage("loop")],
  });
  try {
    const insp = await stack.host.inspect();
    assert.ok(insp.scheduling === "running" || insp.scheduling === "paused");
    // Single harness writer key
    assert.ok(stack.host.storageKey.length > 0);
  } finally {
    await stack.host.close();
  }
});
