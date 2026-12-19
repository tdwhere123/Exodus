import { assert, it } from "@effect/vitest";
import {
  NodeId,
  PositiveInt,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { makeAssistantStreamingFilter } from "../../../../src/execution/engine/policy/messages/assistantStreaming.ts";
import type { ProviderAdapterV2Event } from "../../../../src/execution/engine/policy/runtime/providerRuntimeEvents.ts";

const owner = {
  driver: ProviderDriverKind.make("pi"),
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  rootNodeId: NodeId.make("root"),
  providerThreadId: ProviderThreadId.make("provider-thread"),
  providerTurnId: ProviderTurnId.make("turn"),
  contentIndex: 0,
  ordinal: PositiveInt.make(1),
  kind: "text" as const,
  timestamp: DateTime.makeUnsafe(0),
  startedAt: DateTime.makeUnsafe(0),
};
const delta = (text: string, prefix = ""): ProviderAdapterV2Event => ({
  ...owner,
  type: "content.delta",
  delta: text,
  text: prefix + text,
});

it("throttles paragraphs and delivers the complete idle tail", () => {
  const content = makeAssistantStreamingFilter("paragraph");
  assert.isNull(content.filter(delta("First"), 0));
  assert.deepInclude(content.filter(delta(".\n\nTail", "First"), 1), {
    type: "content.snapshot",
    text: "First.\n\n",
  });
  assert.isNull(content.filter(delta(" continues", "First.\n\nTail"), 2));
  assert.isEmpty(content.takeIdleFlushes(801));
  assert.deepInclude(content.takeIdleFlushes(802)[0], {
    text: "First.\n\nTail continues",
    streaming: true,
  });
  assert.isNull(content.nextIdleFlushAt());
  assert.deepInclude(
    content.filter({ ...owner, type: "content.completed", text: "Revised final" }, 900),
    {
      text: "Revised final",
      streaming: false,
    },
  );
  assert.isEmpty(content.takeIdleFlushes(2000));
});

it("buffers reasoning until completion in turn mode and isolates the next turn's content index", () => {
  const content = makeAssistantStreamingFilter("turn");
  assert.isNull(
    content.filter(
      { ...owner, type: "content.delta", kind: "reasoning", delta: "Thinking", text: "Thinking" },
      0,
    ),
  );
  assert.isNull(content.nextIdleFlushAt());
  assert.isEmpty(content.takeIdleFlushes(2000));
  assert.deepInclude(
    content.filter(
      { ...owner, type: "content.completed", kind: "reasoning", text: "Thought" },
      2001,
    ),
    {
      kind: "reasoning",
      text: "Thought",
      streaming: false,
    },
  );
  const next = { ...owner, providerTurnId: ProviderTurnId.make("next") };
  assert.isNull(
    content.filter({ ...next, type: "content.delta", delta: "New", text: "New" }, 2002),
  );
  assert.deepInclude(
    content.filter({ ...next, type: "content.completed", text: "New final" }, 2003),
    {
      providerTurnId: next.providerTurnId,
      text: "New final",
    },
  );
});

it("keeps fenced code together and delivers reasoning and text independently", () => {
  const content = makeAssistantStreamingFilter("paragraph");
  assert.isNull(content.filter(delta("```ts\nconst x = 1;\n\n"), 0));
  assert.deepInclude(
    content.filter(
      {
        ...owner,
        contentIndex: 1,
        ordinal: PositiveInt.make(2),
        kind: "reasoning",
        type: "content.delta",
        delta: "Reason.\n\nTail",
        text: "Reason.\n\nTail",
      },
      1,
    ),
    { text: "Reason.\n\n" },
  );
  assert.deepInclude(content.filter(delta("```\nTail", "```ts\nconst x = 1;\n\n"), 2), {
    text: "```ts\nconst x = 1;\n\n```\n",
  });
  assert.lengthOf(content.takeIdleFlushes(802), 2);
});

it("keeps a child's pre-handoff prefix when its new Run flushes before interruption", () => {
  const first = makeAssistantStreamingFilter("paragraph");
  first.filter(delta("First"), 0);
  assert.deepInclude(first.takeIdleFlushes(800)[0], { text: "First" });
  const successor = makeAssistantStreamingFilter("paragraph");
  assert.isNull(successor.filter(delta(" second", "First"), 900));
  assert.deepInclude(successor.takeIdleFlushes(1700)[0], {
    text: "First second",
    streaming: true,
    startedAt: owner.startedAt,
  });
});
