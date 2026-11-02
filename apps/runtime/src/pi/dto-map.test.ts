import assert from "node:assert/strict";
import { test } from "node:test";
import { WorkOutcomeSchema } from "@exodus/contracts";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import {
  mapConversation,
  mapEntry,
  mapSettledTask,
  toWorkOutcomeSketch,
} from "./dto-map.js";
import { BACKGROUND_CONTEXT, openTestStack } from "./test-stack.js";
import { basePromptExtension } from "./extensions.js";

test("dto-map: conversation/entry/settled → Exodus DTO + WorkOutcome", async () => {
  const stack = await openTestStack({
    extensions: [basePromptExtension()],
    responses: [fauxAssistantMessage("mapped")],
  });
  try {
    const root = await stack.host.root();
    const dto = mapConversation(root, "root");
    assert.equal(dto.ownershipKind, "root");
    assert.ok(dto.conversationId.length > 0);

    const sub = await root.submit({ type: "input", content: "hello map", requestId: "map-1" }, BACKGROUND_CONTEXT);
    await sub.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);

    const page = await root.entries({}, 20, undefined, BACKGROUND_CONTEXT);
    assert.ok(page.items.length > 0);
    const entryDto = mapEntry(page.items[0]!);
    assert.equal(entryDto.conversationId, dto.conversationId);
    assert.ok(entryDto.kind.length > 0);
    assert.ok(entryDto.actor.kind);

    const inspection = await stack.host.inspect();
    // After idle, live tasks empty; use waitForTask via settled from submission path is enough.
    // Build a synthetic settled sketch from a completed run by reading terminal tasks if any remain.
    const settledSketch = {
      taskId: "t-demo",
      status: "completed" as const,
      summary: "completed",
    };
    const mapped = mapSettledTask({
      id: 1 as never,
      conversationId: root.id,
      kind: "pi.generation",
      version: 1,
      input: {},
      background: false,
      abortRequested: false,
      state: { status: "terminal", outcome: { status: "completed", result: { entryId: 1 } } },
    });
    assert.equal(mapped.status, "completed");
    const outcome = toWorkOutcomeSketch(settledSketch, {
      workItemId: "wi-1",
      attemptId: "at-1",
      assignmentEpoch: 0,
    });
    assert.equal(WorkOutcomeSchema.parse(outcome).status, "succeeded");
    void inspection;
  } finally {
    await stack.host.close();
  }
});
