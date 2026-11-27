import {
  CommandId,
  MessageId,
  ThreadId,
  type NodeId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import type { ModelSelection, OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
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
import * as Ref from "effect/Ref";

import * as ExodusMcpAccess from "../../../access/session/McpAccess.ts";
import {
  DispatchModeLimit,
  type DispatchModeRefusal,
} from "../../../execution/engine/policy/DispatchModeLimit.ts";
import { placeholderThreadTitle } from "../../../execution/engine/policy/messages/placeholderThreadTitle.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import { userFacingDispatchErrorMessage } from "../../../execution/engine/policy/messages/UserFacingErrors.ts";
import type { makeCallerContext } from "../access/callerContext.ts";
import { resolveInteractionMode, resolveRuntimeMode } from "../../../protocol/command/delegatedTaskModes.ts";
import type { McpInvocationScope, McpThreadInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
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
  if (detail.length <= 80) return detail;
  let end = 77;
  const previous = detail.charCodeAt(end - 1);
  const next = detail.charCodeAt(end);
  if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
    end -= 1;
  }
  return `${detail.slice(0, end)}...`;
}

type ThreadCreationManagement = Pick<
  ThreadManagementService.ThreadManagementService["Service"],
  "hasReceipt" | "getThreadShell" | "getThreadRecords" | "dispatch"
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

export const makeThreadCreation = ({
  threadManagement,
  callerContext,
  requestKey,
  loadProviders,
  parentWorkspaceCwd,
  resolveTargetRechecking,
  assertTargetEnabledForProject,
}: ThreadCreationDependencies) => {
  // Shares OrchestratorMcpService.createThreads's span while creating each thread sequentially.
  const dispatchInitialThreadMessage = Effect.fnUntraced(function* (input: {
    readonly scope: McpThreadInvocationScope;
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly index: number;
    readonly initialMessage: {
      readonly senderThreadId: ThreadId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly attachments: [];
    };
    readonly modelSelection: ModelSelection;
  }) {
    const currentParent = (yield* callerContext.loadThreadRecords(input.scope.thread.threadId, []))
      .thread;
    const refused = yield* Ref.make<DispatchModeRefusal | undefined>(undefined);
    yield* threadManagement
      .dispatch({
        ...input.initialMessage,
        type: "message.dispatch",
        createdBy: "agent",
        creationSource: "mcp",
        commandId: input.commandId,
        threadId: input.threadId,
        modelSelection: input.modelSelection,
        dispatchMode: { type: "start_immediately" },
      })
      .pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: currentParent.runtimeMode,
          interactionMode: currentParent.interactionMode,
          refused,
        }),
        Effect.mapError((error) =>
          error._tag === "ThreadManagementProviderInstanceDisabledError"
            ? threadManagementFailure(error)
            : failure(
                "orchestration_error",
                `Unable to start thread ${input.index + 1}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
              ),
        ),
        Effect.catch((error) =>
          Effect.flatMap(Ref.get(refused), (refusal) =>
            Effect.fail(
              refusal === undefined
                ? error
                : failure(
                    refusal.mode === "runtime"
                      ? "runtime_mode_escalation_denied"
                      : "interaction_mode_escalation_denied",
                    `Thread ${refusal.threadId} now runs in ${refusal.runtimeMode}/${refusal.interactionMode} mode, above this thread's.`,
                  ),
            ),
          ),
        ),
      );
  });

  // Shares OrchestratorMcpService.createThreads's span for one requested child thread.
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
      .dispatch({
        type: "thread.create",
        createdBy: "agent",
        creationSource: "mcp",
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
      })
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to create thread ${index + 1}: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
          ),
        ),
      );
    // A receipt can appear after target resolution; use the committed thread's selection.
    const resolvedModelSelection = (yield* threadManagement
      .getThreadRecords(threadId, [])
      .pipe(Effect.mapError(threadManagementFailure))).thread.modelSelection;
    // A replayed creation that carried no prompt has no run yet.
    if (
      initialMessage !== undefined &&
      !created.storedEvents.some(({ event }) => event.type === "run.created")
    ) {
      yield* dispatchInitialThreadMessage({
        scope,
        commandId: stableCommandId({
          scope,
          requestKey: input.key,
          operation: "dispatch-thread",
          index,
        }),
        threadId,
        index,
        initialMessage,
        modelSelection: resolvedModelSelection,
      });
    }
    const projection = yield* callerContext.loadThreadRecords(threadId, ["runs"]);
    const run = projection.runs.at(-1);
    yield* threadManagement
      .dispatch({
        type: "thread.created.record",
        commandId: stableCommandId({
          scope,
          requestKey: input.key,
          operation: "record-created-thread",
          index,
        }),
        parentThreadId: scope.thread.threadId,
        parentRunId: input.parentRunId,
        parentNodeId: input.parentNodeId,
        targetThreadId: threadId,
        targetRunId: run?.id ?? null,
      })
      .pipe(
        Effect.mapError((error) =>
          failure(
            "orchestration_error",
            `Unable to record thread ${index + 1} in the parent timeline: ${userFacingDispatchErrorMessage(error) ?? errorMessage(error)}`,
          ),
        ),
      );
    return {
      threadId,
      link: formatThreadLink(
        { environmentId: scope.environmentId, threadId },
        projection.thread.title,
      ),
      runId: run?.id ?? null,
      status: run?.status ?? "idle",
      title: projection.thread.title,
      createdBy: projection.thread.createdBy,
      creationSource: projection.thread.creationSource,
      providerInstanceId: resolvedModelSelection.instanceId,
      model: resolvedModelSelection.model,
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
