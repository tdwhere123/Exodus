import type { OrchestrationV2Run } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import { subagentResultForRun } from "@exodus/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "./ThreadManagementService.ts";
import type { ThreadManagementWaitResult } from "./management/threadManagementTypes.ts";

export type WorkflowThreadWaitResult = ThreadManagementWaitResult;

type ReadTurnReplyError = Effect.Error<
  ReturnType<ThreadManagement.ThreadManagementService["Service"]["getThreadRecords"]>
>;

export interface WorkflowThreadPortShape {
  readonly getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"];
  readonly waitForThread: ThreadManagement.ThreadManagementService["Service"]["waitForThread"];
  readonly readTurnReply: (
    threadId: ThreadId,
    run: OrchestrationV2Run,
  ) => Effect.Effect<string, ReadTurnReplyError>;
  readonly interruptThread: ThreadManagement.ThreadManagementService["Service"]["interruptThread"];
}

export class WorkflowThreadPort extends Context.Service<
  WorkflowThreadPort,
  WorkflowThreadPortShape
>()("@exodus/server/execution/engine/threads/WorkflowThreadPort") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return WorkflowThreadPort.of({
    getThreadShell: threads.getThreadShell,
    waitForThread: threads.waitForThread,
    readTurnReply: Effect.fn("WorkflowThreadPort.readTurnReply")(function* (threadId, run) {
      const records = yield* threads.getThreadRecords(threadId, [
        "messages",
        "turnItems",
        "providerTurns",
      ]);
      return subagentResultForRun(records, run).text;
    }),
    interruptThread: threads.interruptThread,
  });
});

export const layer = Layer.effect(WorkflowThreadPort, make);
