import {
  CommandId,
  MessageId,
  ThreadId,
  type NodeId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type {
  OrchestratorMcpCreateThreadsInput,
  OrchestratorMcpCreateThreadsResult,
  OrchestratorMcpCreatedThread,
  OrchestratorMcpFailure,
  OrchestratorMcpTarget,
} from "@exodus/contracts/protocol/mcp";
import type { ServerProvider } from "@exodus/contracts/host";
import { formatThreadLink } from "@exodus/shared/threadLinks";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import { isDispatchModeRefusal } from "../../../execution/engine/policy/DispatchModeLimit.ts";
import {
  clipThreadTitle,
  placeholderThreadTitle,
} from "../../../execution/engine/policy/messages/placeholderThreadTitle.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import {
  resolveInteractionMode,
  resolveRuntimeMode,
} from "../../../protocol/command/delegatedTaskModes.ts";
import type {
  McpInvocationScope,
  McpThreadInvocationScope,
} from "../../../protocol/command/McpInvocationContext.ts";
import { errorMessage, failure, threadManagementFailure } from "../access/threadAccess.ts";
import { type ResolvedTarget, stableCommandId, stablePart } from "./threadControl.ts";

function stableThreadId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): ThreadId {
  return ThreadId.make(
    [
      "thread",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function stableMessageId(input: {
  readonly scope: McpInvocationScope;
  readonly requestKey: string;
  readonly index: number;
}): MessageId {
  return MessageId.make(
    [
      "message",
      "mcp",
      stablePart(input.scope.requestNamespace),
      stablePart(input.requestKey),
      String(input.index),
    ].join(":"),
  );
}

function threadTitle(input: {
  readonly parentTitle: string;
  readonly prompt: string | undefined;
  readonly title: string | undefined;
  readonly index: number;
}): string {
  const detail = input.title?.trim() || input.prompt?.trim();
  if (!detail) return placeholderThreadTitle(input.parentTitle, input.index);
  return clipThreadTitle(detail);
}

type ThreadCreationManagement = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  "hasReceipt" | "getThreadShell" | "createSiblingThread"
>;

interface ThreadCreationDependencies {
  readonly threadManagement: ThreadCreationManagement;
  readonly callerContext: Pick<
    ReturnType<typeof makeCallerContext>,
    "loadThreadCaller" | "loadThreadRecords"
  >;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
  readonly loadProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly parentWorkspaceCwd: (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
  ) => Effect.Effect<string | undefined>;
  readonly resolveTargetRechecking: (input: {
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly target: OrchestratorMcpTarget | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly cwd: string | undefined;
    readonly skipProjectEnablementFilter?: boolean;
  }) => Effect.Effect<ResolvedTarget, OrchestratorMcpFailure>;
  readonly assertTargetEnabledForProject: (
    parent: Pick<OrchestrationV2ThreadProjection, "thread">,
    commandId: CommandId,
    target: ResolvedTarget,
  ) => Effect.Effect<void, OrchestratorMcpFailure>;
}

const isSiblingCreateError = Schema.is(ThreadManagementService.ThreadManagementSiblingCreateError);

export const makeThreadCreation = ({
  threadManagement,
  callerContext,
  requestKey,
  loadProviders,
  parentWorkspaceCwd,
  resolveTargetRechecking,
  assertTargetEnabledForProject,
}: ThreadCreationDependencies) => {
  const siblingCreateFailure = (error: unknown) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      error._tag === "ThreadManagementProviderInstanceDisabledError"
    ) {
      return threadManagementFailure(error);
    }
    if (isSiblingCreateError(error)) {
      if (isDispatchModeRefusal(error.cause)) {
        return failure(
          error.cause.mode === "runtime"
            ? "runtime_mode_escalation_denied"
            : "interaction_mode_escalation_denied",
          `Thread ${error.cause.threadId} now runs in ${error.cause.runtimeMode}/${error.cause.interactionMode} mode, above this thread's.`,
        );
      }
      const detail = userFacingDispatchErrorMessage(error.cause) ?? errorMessage(error.cause);
      const prefix =
        error.phase === "create"
          ? `Unable to create thread ${error.index + 1}: `
          : error.phase === "start"
            ? `Unable to start thread ${error.index + 1}: `
            : `Unable to record thread ${error.index + 1} in the parent timeline: `;
      return failure("orchestration_error", `${prefix}${detail}`);
    }
    return threadManagementFailure(error);
  };

  const createSingleThread = Effect.fnUntraced(function* (input: {
    readonly scope: McpThreadInvocationScope;
    readonly parent: Pick<OrchestrationV2ThreadProjection, "thread">;
    readonly parentRunId: RunId;
    readonly parentNodeId: NodeId;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly cwd: string | undefined;
    readonly key: string;
    readonly request: OrchestratorMcpCreateThreadsInput["threads"][number];
    readonly index: number;
  }) {
    const { scope, parent, request, index } = input;
    const commandId = stableCommandId({
      scope,
      requestKey: input.key,
      operation: "create-thread",
      index,
    });
    const threadId = stableThreadId({
      scope,
      requestKey: input.key,
      index,
    });
    const isRetryOfAcceptedCreation = yield* threadManagement.hasReceipt(commandId);
    const committedThread = isRetryOfAcceptedCreation
      ? yield* threadManagement
          .getThreadShell(threadId)
          .pipe(Effect.mapError(threadManagementFailure))
      : null;
    const target = yield* resolveTargetRechecking({
      parent,
      target:
        committedThread === null
          ? request.target
          : {
              ...request.target,
              providerInstanceId: committedThread.modelSelection.instanceId,
            },
      providers: input.providers,
      cwd: input.cwd,
      skipProjectEnablementFilter: isRetryOfAcceptedCreation,
    });
    const runtimeMode = yield* resolveRuntimeMode(
      parent.thread.runtimeMode,
      request.runtimeMode,
      target,
    );
    const interactionMode = yield* resolveInteractionMode(
      parent.thread.interactionMode,
      request.interactionMode,
    );
    yield* assertTargetEnabledForProject(parent, commandId, target);
    const title = threadTitle({
      parentTitle: parent.thread.title,
      prompt: request.prompt,
      title: request.title,
      index,
    });
    const initialMessage =
      request.prompt === undefined
        ? undefined
        : {
            senderThreadId: scope.thread.threadId,
            messageId: stableMessageId({
              scope,
              requestKey: input.key,
              index,
            }),
            text: request.prompt,
            attachments: [] as [],
          };
    const created = yield* threadManagement
      .createSiblingThread({
        commandId,
        threadId,
        projectId: parent.thread.projectId,
        title,
        ...(request.title?.trim() ? { titleRenamed: true } : {}),
        modelSelection: target.modelSelection,
        runtimeMode,
        interactionMode,
        branch: parent.thread.branch,
        worktreePath: parent.thread.worktreePath,
        ...(parent.thread.linkOrigin === undefined ? {} : { linkOrigin: parent.thread.linkOrigin }),
        ...(initialMessage === undefined ? {} : { initialMessage }),
        dispatchCommandId: stableCommandId({
          scope,
          requestKey: input.key,
          operation: "dispatch-thread",
          index,
        }),
        recordCommandId: stableCommandId({
          scope,
          requestKey: input.key,
          operation: "record-created-thread",
          index,
        }),
        parentThreadId: scope.thread.threadId,
        parentRunId: input.parentRunId,
        parentNodeId: input.parentNodeId,
        createdBy: "agent",
        creationSource: "mcp",
        index,
      })
      .pipe(Effect.mapError(siblingCreateFailure));
    return {
      threadId,
      link: formatThreadLink(
        { environmentId: scope.environmentId, threadId },
        created.thread.title,
      ),
      runId: created.run?.id ?? null,
      status: created.run?.status ?? "idle",
      title: created.thread.title,
      createdBy: created.thread.createdBy,
      creationSource: created.thread.creationSource,
      providerInstanceId: created.modelSelection.instanceId,
      model: created.modelSelection.model,
    } satisfies OrchestratorMcpCreatedThread;
  });

  const createThreads = Effect.fn("OrchestratorMcpService.createThreads")(function* (
    callerScope: McpInvocationScope,
    input: OrchestratorMcpCreateThreadsInput,
  ) {
    const { scope, parent } = yield* callerContext.loadThreadCaller(callerScope, "create_threads");
    yield* ExodusMcpAccess.authorizeTarget(scope, { projectId: parent.thread.projectId });
    const parentRun = ThreadManagementService.latestActiveRun(parent);
    if (
      parentRun === undefined ||
      parentRun.rootNodeId === null ||
      parentRun.providerInstanceId !== scope.thread.providerInstanceId
    ) {
      return yield* failure(
        "parent_not_active",
        "Thread creation requires an active run owned by this MCP provider session.",
      );
    }
    const parentNodeId = parentRun.rootNodeId;
    const providers = yield* loadProviders;
    const cwd = yield* parentWorkspaceCwd(parent);
    const key = yield* requestKey(input.clientRequestId);
    const created = yield* Effect.forEach(
      input.threads,
      (request, index) =>
        createSingleThread({
          scope,
          parent,
          parentRunId: parentRun.id,
          parentNodeId,
          providers,
          cwd,
          key,
          request,
          index,
        }),
      { concurrency: 1 },
    );
    return { threads: created } satisfies OrchestratorMcpCreateThreadsResult;
  });

  return { createThreads };
};
