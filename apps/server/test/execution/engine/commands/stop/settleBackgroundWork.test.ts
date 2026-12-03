import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2ProviderThread,
  OrchestrationV2ServerCommand,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { makeSettleBackgroundWork } from "../../../../../src/execution/engine/commands/stop/settleBackgroundWork.ts";
import { makeEndNativeSubagentTrees } from "../../../../../src/execution/engine/commands/stop/nativeSubagentTrees.ts";

const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");
const threadId = ThreadId.make("thread:roster-probe");
const providerThreadId = ProviderThreadId.make("provider-thread:roster");
const sessionId = ProviderSessionId.make("session:roster");
const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");

const command = {
  type: "thread.background-work.settle",
  commandId: CommandId.make("cmd:roster-probe"),
  threadId,
  providerThreadId,
  providerTurnId: undefined,
} as unknown as Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.background-work.settle" }
>;

const providerThread: OrchestrationV2ProviderThread = {
  id: providerThreadId,
  driver,
  providerInstanceId: instanceId,
  providerSessionId: sessionId,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: null,
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  pendingBackgroundTasks: [{ taskId: "task:1", kind: "subagent" }],
  createdAt: now,
  updatedAt: now,
};

describe("background work roster", () => {
  it.effect("keeps the roster when the live probe fails", () =>
    Effect.gen(function* () {
      const events = yield* Ref.make<
        Array<{ type: string; payload?: { pendingBackgroundTasks?: unknown } }>
      >([]);
      const settleBackgroundWork = makeSettleBackgroundWork({
        idAllocator: {
          allocate: {
            event: () => Effect.succeed("event:roster" as never),
          },
        } as never,
        providerSessions: {
          get: () =>
            Effect.succeedSome({
              hasPendingBackgroundWorkForThread: () => Effect.die("probe failed"),
            }),
        } as never,
        endNativeSubagentTrees: makeEndNativeSubagentTrees({
          idAllocator: {
            allocate: { event: () => Effect.succeed("event:tree" as never) },
          } as never,
          projectionStore: { getThreadRecords: () => Effect.die("unused") } as never,
        }),
      });
      yield* settleBackgroundWork({
        command,
        events: events as never,
        projection: {
          runs: [],
          nodes: [],
          subagents: [],
          turnItems: [],
          providerThreads: [providerThread],
        },
        stoppedProviderThreadId: providerThreadId,
        throughRunOrdinal: 1,
        now,
      });
      const emitted = yield* Ref.get(events);
      assert.isFalse(
        emitted.some(
          (event) =>
            event.type === "provider-thread.updated" &&
            Array.isArray(event.payload?.pendingBackgroundTasks) &&
            event.payload.pendingBackgroundTasks.length === 0,
        ),
      );
    }),
  );
});
