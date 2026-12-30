import type { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import { isExodusMcpToolAllowed } from "@exodus/provider-core/server/toolCeiling";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import type { ToolExecutionCredential } from "../../../source/reader/personaAccess.ts";
import * as McpToolAccess from "./McpToolAccess.ts";

export const enabledForExecution = (toolName: string, { allowWorker }: { allowWorker: boolean }) =>
  McpToolAccess.onlyFromCallingThreadWhen(() => {
    const fiber = Fiber.getCurrent();
    const scope =
      fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
    return (
      scope?.thread?.execution !== undefined &&
      (allowWorker || scope.executionKind !== "ephemeral_worker") &&
      scope.executionToolIds !== undefined &&
      isExodusMcpToolAllowed(scope.executionToolIds, toolName)
    );
  });

export const requireExecutionCredential = Effect.fn("ExodusMcp.requireExecutionCredential")(
  function* (toolName: string, denied: OrchestratorMcpFailure) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const { thread } = yield* McpInvocationContext.requireThreadScope(scope, toolName);
    if (thread.execution === undefined) return yield* denied;
    return {
      threadId: thread.threadId,
      providerInstanceId: thread.providerInstanceId,
      execution: thread.execution,
    } satisfies ToolExecutionCredential;
  },
);
