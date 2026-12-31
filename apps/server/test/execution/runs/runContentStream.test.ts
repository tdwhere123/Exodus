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
import { makeAssistantStreamingFilter } from "../../../src/execution/policy/messages/assistantStreaming.ts";
import type { RuntimeRunEvent } from "../../../src/execution/policy/runtime/providerRuntimeEvents.ts";

const owner = {
  driver: ProviderDriverKind.make("pi"),
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  rootNodeId: NodeId.make("root"),
  providerThreadId: ProviderThreadId.make("provider-thread"),
  turnId: "turn",
  providerTurnId: ProviderTurnId.make("turn"),
  contentIndex: 0,
  ordinal: PositiveInt.make(1),
  kind: "text" as const,
  timestamp: DateTime.makeUnsafe(0),
  startedAt: DateTime.makeUnsafe(0),
};
const delta = (text: string, prefix = ""): RuntimeRunEvent => ({
  ...owner,
  type: "content.updated",
  phase: "delta",
  delta: text,
  text: prefix + text,
});

it("throttles paragraphs and delivers the complete idle tail", () => {
  const content = makeAssistantStreamingFilter("paragraph");
  assert.isNull(content.filter(delta("First"), 0));
  assert.deepEqual(content.filter(delta(".\n\nTail", "First"), 1), {
    ...owner,
    type: "content.updated",
    phase: "delta",
    publishedText: "First.\n\n",
  });
  assert.isNull(content.filter(delta(" continues", "First.\n\nTail"), 2));
  assert.isEmpty(content.takeIdleFlushes(801));
  assert.deepInclude(content.takeIdleFlushes(802)[0], {
    publishedText: "First.\n\nTail continues",
    type: "content.updated",
    phase: "delta",
  });
  assert.isNull(content.nextIdleFlushAt());
  assert.deepInclude(
    content.filter(
      { ...owner, type: "content.updated", phase: "completed", text: "Revised final" },
      900,
    ),
    {
      publishedText: "Revised final",
      type: "content.updated",
      phase: "completed",
    },
  );
  assert.isEmpty(content.takeIdleFlushes(2000));
});

it("buffers reasoning until completion in turn mode and isolates the next turn's content index", () => {
  const content = makeAssistantStreamingFilter("turn");
  assert.isNull(
    content.filter(
      {
        ...owner,
        type: "content.updated",
        phase: "delta",
        kind: "reasoning",
        delta: "Thinking",
        text: "Thinking",
      },
      0,
    ),
  );
  assert.isNull(content.nextIdleFlushAt());
  assert.isEmpty(content.takeIdleFlushes(2000));
  assert.deepInclude(
    content.filter(
      { ...owner, type: "content.updated", phase: "completed", kind: "reasoning", text: "Thought" },
      2001,
    ),
    {
      kind: "reasoning",
      publishedText: "Thought",
      type: "content.updated",
      phase: "completed",
    },
  );
  const next = { ...owner, turnId: "next", providerTurnId: ProviderTurnId.make("next") };
  assert.isNull(
    content.filter(
      { ...next, type: "content.updated", phase: "delta", delta: "New", text: "New" },
      2002,
    ),
  );
  assert.deepInclude(
    content.filter(
      { ...next, type: "content.updated", phase: "completed", text: "New final" },
      2003,
    ),
    {
      providerTurnId: next.providerTurnId,
      publishedText: "New final",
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
        type: "content.updated",
        phase: "delta",
        delta: "Reason.\n\nTail",
        text: "Reason.\n\nTail",
      },
      1,
    ),
    { publishedText: "Reason.\n\n" },
  );
  assert.deepInclude(content.filter(delta("```\nTail", "```ts\nconst x = 1;\n\n"), 2), {
    publishedText: "```ts\nconst x = 1;\n\n```\n",
  });
  assert.lengthOf(content.takeIdleFlushes(802), 2);
});

it("keeps a child's pre-handoff prefix when its new Run flushes before interruption", () => {
  const first = makeAssistantStreamingFilter("paragraph");
  first.filter(delta("First"), 0);
  assert.deepInclude(first.takeIdleFlushes(800)[0], { publishedText: "First" });
  const successor = makeAssistantStreamingFilter("paragraph");
  assert.isNull(successor.filter(delta(" second", "First"), 900));
  assert.deepInclude(successor.takeIdleFlushes(1700)[0], {
    publishedText: "First second",
    type: "content.updated",
    phase: "delta",
    startedAt: owner.startedAt,
  });
});

it("publishes the first nonempty Pi snapshot immediately and never slides the 48ms window", () => {
  const content = makeAssistantStreamingFilter("continuous");
  assert.isNull(content.filter(delta(""), 0));
  let text = "看";
  assert.deepInclude(content.filter(delta(text), 2), { publishedText: text });
  const chunks = [
    "一下",
    "这些",
    "文件",
    "，",
    "先",
    "读取",
    "表头",
    "。",
    "\n```js\n",
    "const ",
    "x = ",
  ];
  let index = 0;
  for (let at = 6; at < 50; at += 4) {
    const chunk = chunks[index++]!;
    assert.isNull(content.filter(delta(chunk, text), at));
    text += chunk;
    assert.equal(content.nextIdleFlushAt(), 50);
    assert.isEmpty(content.takeIdleFlushes(at));
  }
  assert.deepInclude(content.takeIdleFlushes(50)[0], { publishedText: text });
  assert.isNull(content.nextIdleFlushAt());
  assert.isNull(content.filter(delta("42", text), 51));
  // A revised final snapshot, even shorter than the draft, wins over the pending suffix.
  const completed = {
    ...owner,
    type: "content.updated",
    phase: "completed",
    text: "已完成。",
  } as const;
  assert.isEmpty(content.takeBefore(completed, 52));
  assert.deepInclude(content.filter(completed, 52), {
    phase: "completed",
    publishedText: "已完成。",
  });
  assert.isEmpty(content.takeIdleFlushes(110));
});

it("keeps cumulative source text across handoff and publishes rewrites without reappending deltas", () => {
  const old = makeAssistantStreamingFilter("continuous");
  old.filter(delta("一半"), 0);
  old.filter(delta("写完", "一半"), 1);
  assert.deepInclude(old.takeBefore(undefined, 2)[0], { publishedText: "一半写完" });
  const resumed = makeAssistantStreamingFilter("continuous");
  assert.deepInclude(resumed.filter(delta("了", "一半写完"), 4), { publishedText: "一半写完了" });
  assert.isNull(resumed.filter(delta("修订"), 10));
  assert.deepInclude(resumed.takeIdleFlushes(52)[0], { publishedText: "修订" });
  assert.isEmpty(resumed.takeBefore(undefined, 52));
});

it("coalesces a sustained open code fence without losing or duplicating a character", () => {
  const content = makeAssistantStreamingFilter("continuous");
  let text = "";
  const visible: Array<[number, string]> = [];
  for (let ms = 0; ms <= 1_008; ms++) {
    if (ms % 4 === 0) {
      const add = ms === 0 ? "```ts\n" : "字";
      const event = content.filter(delta(add, text), ms);
      text += add;
      if (event && "publishedText" in event) visible.push([ms, event.publishedText]);
    }
    for (const { publishedText } of content.takeIdleFlushes(ms)) visible.push([ms, publishedText]);
  }
  assert.lengthOf(visible, 22);
  for (const [i, [at, snapshot]] of visible.entries()) {
    assert.equal(at, i * 48);
    assert.equal(snapshot, "```ts\n" + "字".repeat(at / 4));
  }
  assert.equal(visible.at(-1)?.[1], text);
});
