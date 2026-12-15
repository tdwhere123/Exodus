import { assert, expect } from "@effect/vitest";
import { RequestId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { WorkAnswerRuntimeRequestCommand } from "@exodus/contracts/work";
import { readWorkAttemptByChildThreadInTx } from "../../../src/work/item/workStore.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { EventSinkV2 } from "../../../src/execution/engine/commit/EventSink.ts";
import { operatorPrincipal } from "../../access/session/Authorization.testkit.ts";
import type { makeBookMcpFixture } from "../access/externalMcp.testkit.ts";
export const target = {
  serverId: "books",
  version: 3,
  tool: "find",
  argumentsJson: '{"query":"Penguin"}',
};
export const invoke = (id: string, argumentsJson: string) => ({
  chunks: [
    {
      toolCalls: [
        {
          id,
          name: "mcp__exodus__exodus_mcp_call",
          arguments: { ...target, requestId: id, argumentsJson },
        },
      ],
    },
  ],
});
export const acceptMcpCalls = Effect.fn("Books.acceptCalls")(function* (
  childThreadId: ThreadId,
  fixture: ReturnType<typeof makeBookMcpFixture>,
  ids: readonly string[],
) {
  const attempt = yield* readWorkAttemptByChildThreadInTx(childThreadId);
  assert(attempt);
  const dispatch = yield* makeCommandDispatch(operatorPrincipal);
  const seen = new Set<string>();
  const events = yield* EventSinkV2;
  const fromWorker = {
    bounded: true,
    threadId: childThreadId,
    afterSequence: 0,
  } as const;
  for (const id of ids) {
    const pending = yield* events
      .stream({ ...fromWorker, eventType: "runtime-request.updated" })
      .pipe(
        Stream.filter(
          ({ event }) =>
            event.type === "runtime-request.updated" &&
            event.payload.status === "pending" &&
            !seen.has(event.payload.id),
        ),
        Stream.runHead,
        Effect.timeout("20 seconds"),
        Effect.map(Option.getOrThrow),
      );
    if (pending.event.type !== "runtime-request.updated")
      return yield* Effect.die("Expected Worker approval");
    const runtimeRequestId = pending.event.payload.id;
    seen.add(runtimeRequestId);
    expect(fixture.calls).toBe(0);
    const answered = yield* dispatch({
      command: WorkAnswerRuntimeRequestCommand,
      requestId: RequestId.make("answer-" + id),
      payload: {
        workItemId: attempt.workItemId,
        attemptId: attempt.attemptId,
        childThreadId,
        runtimeRequestId,
        response: { kind: "approval", decision: "accept" },
      },
    });
    expect(answered.outcome.kind).toBe("success");
  }
});
