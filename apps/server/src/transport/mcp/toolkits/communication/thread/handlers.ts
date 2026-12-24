import { isProviderSignOutPrompt } from "../../../../../execution/policy/CommandPolicy.ts";
import {
  EventId,
  NonNegativeInt,
  RuntimeRequestId,
  ThreadId,
  type WorkAttemptId,
  type CommandId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import { LOCAL_TARGET_ENVIRONMENT } from "@exodus/contracts/work";
import * as DateTime from "effect/DateTime";
import * as SqlClient from "effect/sql/SqlClient";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type { ExecutionThreadProjection, ExecutionCommand } from "@exodus/contracts/execution";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { Tool } from "effect/ai";
import { modelSelectionCommandType } from "@exodus/shared/model";
import { topOfPinnedRunOrderKey } from "@exodus/shared/pinOrderKey";

import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { assertSameLink } from "../../../access/linkOrigin.ts";
import {
  authorizeMcpTarget,
  isMcpTargetVisible,
} from "../../../../../access/policy/PolicyEngine.ts";
import {
  assertLiveCaller,
  assertTargetWithinLimits,
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../../access/threadAccess.ts";
import {
  escalateWorkerQuestion,
  hasEphemeralWorkerExecutionBinding,
  isNonWakingWorkerSubagent,
  isWorkerQuestionOrigin,
  RuntimeRequestActor,
  RuntimeRequestBotActor,
} from "../../../../../execution/binding/executionDispatch.ts";
import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import { ProjectionStoreV2 } from "../../../../../execution/projection/ProjectionStore.ts";
import {
  isThreadOrganizationWrite,
  type ThreadOrganizationWrite,
} from "../../../../../execution/commands/thread/threadOrganization.ts";
import {
  isThreadRetentionCommand,
  type ThreadRetentionCommand,
} from "../../../../../execution/commands/thread/retention/ThreadRetention.ts";
import type * as ThreadManagement from "../../../../../execution/threads/ThreadManagementService.ts";
import * as ThreadSearch from "../../../../../execution/streams/ThreadSearch.ts";
import { queuedRunsInDeliveryOrder } from "../../../../../execution/kernel/queue/queueOrder.ts";
import { encodeRemoteRunJson } from "../../../../../work/item/workRowCodec.ts";
import {
  readWorkAttemptByChildThreadInTx,
  readWorkAttemptInTx,
  readWorkItemInTx,
  workAttemptChange,
} from "../../../../../work/item/workStore.ts";
import { OrchestrationEventStore } from "../../../../../platform/sqlite/OrchestrationEventStore.ts";
import { remoteReturnStorageId } from "../../../../../work/remote/remoteAttemptSettlement.ts";
import { answerRemoteWorkerAttempt } from "../../../../../work/remote/remoteWorkerDriver.ts";
import { ThreadToolkit } from "./tools.ts";

function queueEntry(
  projection: Pick<ExecutionThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  const characters = Array.from(message.text);
  return {
    queuedRunId: run.id,
    revision: run.queueRevision ?? 0,
    text: characters.slice(0, limit).join(""),
    truncated: characters.length > limit,
  };
}
type ThreadCommand = Extract<
  ExecutionCommand,
  Parameters<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>[0] & {
    threadId: ThreadId;
  }
>;

const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => ThreadCommand,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

const isNonWakingDelegatedThread = Effect.fn("mcp.isNonWakingDelegatedThread")(function* (
  threads: ThreadManagement.ThreadManagementService["Service"],
  projection: Pick<ExecutionThreadProjection, "thread" | "runs">,
) {
  if (projection.thread.lineage.parentThreadId !== null) {
    const parent = yield* threads.getThreadRecords(projection.thread.lineage.parentThreadId, [
      "subagents",
    ]);
    if (
      isNonWakingWorkerSubagent({
        childThreadId: projection.thread.id,
        forkedFrom: projection.thread.forkedFrom,
        parentSubagents: parent.subagents,
        taskIds: projection.runs.flatMap((run) =>
          run.delegatedTaskId === undefined ? [] : [run.delegatedTaskId],
        ),
      })
    ) {
      return true;
    }
  }
  return false;
}, Effect.mapError(unavailable));

const workerQuestionDenied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Worker runtime requests are for the human user. A dispatching Bot may access its Worker's pending questions.",
});

const readLiveBotCaller = Effect.fn("mcp.readLiveBotCaller")(function* (
  scope: McpInvocationContext.McpInvocationScope,
) {
  const thread = scope.thread;
  if (thread?.execution === undefined || scope.executionKind === "ephemeral_worker") return;
  const authorization = Option.getOrUndefined(yield* Effect.serviceOption(SourceAuthorization));
  if (authorization === undefined) return;
  const decision = yield* authorization
    .authorizeExecution(thread)
    .pipe(Effect.mapError(unavailable));
  if (decision.decision !== "allow" || decision.subject !== "exodus") return;
  const caller = yield* authorization
    .readLiveCallerByThread(thread.threadId)
    .pipe(Effect.mapError(unavailable));
  if (
    caller === undefined ||
    caller.bindingId !== thread.execution.bindingId ||
    caller.generation !== thread.execution.bindingGeneration
  ) {
    return;
  }
  return caller;
});

const readWorkerQuestionCaller = Effect.fn("mcp.readWorkerQuestionCaller")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  workerThreadId: ThreadId,
) {
  const caller = yield* readLiveBotCaller(scope);
  if (caller === undefined) return;
  if (yield* isWorkerQuestionOrigin(workerThreadId, caller).pipe(Effect.mapError(unavailable))) {
    return caller;
  }
});

const readRemoteWorkerPendingContext = Effect.fn("mcp.readRemoteWorkerPendingContext")(function* (
  context: Effect.Success<ReturnType<typeof readCaller>>,
  target: ThreadId,
) {
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));
  if (sql === undefined) return null;
  const attempt = yield* readWorkAttemptByChildThreadInTx(target).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(unavailable),
  );
  if (
    attempt === undefined ||
    attempt.targetEnvironmentId === undefined ||
    attempt.targetEnvironmentId === LOCAL_TARGET_ENVIRONMENT
  ) {
    return null;
  }
  const caller = yield* readLiveBotCaller(context.scope);
  if (caller === undefined) return undefined;
  const [authorized] = yield* sql`
    SELECT 1
    FROM exodus_work_attempts attempt
    JOIN exodus_work_items work ON work.current_attempt_id = attempt.attempt_id
      AND work.work_item_id = attempt.work_item_id
    JOIN exodus_execution_bindings worker ON worker.binding_id = attempt.binding_id
    JOIN exodus_execution_bindings origin ON origin.binding_id = work.origin_binding_id
    JOIN exodus_bots bot ON bot.bot_id = origin.bot_id
    JOIN exodus_bots responsible ON responsible.bot_id = worker.bot_id
    JOIN exodus_threads parent ON parent.thread_id = origin.thread_id
    WHERE attempt.attempt_id = ${attempt.attemptId}
      AND attempt.child_thread_id = ${target}
      AND worker.thread_id = ${target}
      AND worker.kind = 'ephemeral_worker' AND worker.status = 'valid'
      AND worker.bot_id = work.responsible_bot_id
      AND worker.environment_id = attempt.target_environment_id
      AND worker.project_id IS attempt.remote_project_id
      AND work.origin_initiator_kind = 'bot' AND work.origin_initiator_bot_id = ${caller.botId}
      AND work.status IN ('open', 'running', 'waiting') AND attempt.phase <> 'result_committed'
      AND origin.bot_id = ${caller.botId} AND origin.thread_id = ${caller.threadId}
      AND origin.binding_id = ${caller.bindingId} AND origin.generation = ${caller.generation}
      AND origin.conversation_id = ${caller.conversationId} AND origin.project_id IS ${caller.projectId}
      AND origin.kind = ${caller.kind} AND origin.kind <> 'ephemeral_worker' AND origin.status = 'valid'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
      AND responsible.lifecycle = 'active' AND responsible.deletion_barrier_at IS NULL
      AND parent.archived_at IS NULL AND parent.deleted_at IS NULL
  `.pipe(Effect.mapError(unavailable));
  if (authorized === undefined) return undefined;
  const workItem = yield* readWorkItemInTx(attempt.workItemId).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(unavailable),
  );
  if (workItem === undefined) return undefined;
  yield* assertLiveCaller(context);
  return { kind: "remote" as const, ...context, sql, attempt, workItem, origin: caller };
});

const readPendingRequestThread = Effect.fn("mcp.readPendingRequestThread")(function* (
  threadId: ThreadId | undefined,
  includeQuestions: boolean,
) {
  const context = yield* readCaller();
  const target = threadId ?? context.caller?.id;
  const fields: ReadonlyArray<"runs" | "runtimeRequests" | "turnItems"> = includeQuestions
    ? ["runs", "runtimeRequests", "turnItems"]
    : ["runs", "runtimeRequests"];
  if (
    target !== undefined &&
    (yield* hasEphemeralWorkerExecutionBinding(target).pipe(Effect.mapError(unavailable)))
  ) {
    const remote = yield* readRemoteWorkerPendingContext(context, target);
    if (remote !== null) return remote;
    const origin = yield* readWorkerQuestionCaller(context.scope, target);
    if (origin === undefined) return;
    yield* assertLiveCaller(context);
    // Worker access is scoped to the admitted origin, including projectless Workers.
    const projection = yield* context.threads
      .getThreadRecords(target, fields, { turnItemTypes: ["user_input_request"] })
      .pipe(Effect.mapError(unavailable));
    if (projection.thread.deletedAt !== null) return;
    return { kind: "local" as const, ...context, projection, origin };
  }
  const native = yield* readThread(threadId, fields);
  if (yield* isNonWakingDelegatedThread(native.threads, native.projection)) return;
  return { kind: "local" as const, ...native, origin: undefined };
});

const readQuestion = Effect.fn("mcp.readQuestion")(function* (
  context: Extract<
    NonNullable<Effect.Success<ReturnType<typeof readPendingRequestThread>>>,
    { readonly kind: "local" }
  >,
  requestId: RuntimeRequestId,
) {
  const { projection, origin } = context;
  const request = projection.runtimeRequests.find(
    (request) => request.id === requestId && request.kind === "user_input",
  );
  if (origin !== undefined && request?.status !== "pending") return yield* workerQuestionDenied;
  const item = projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { request, item };
});
/** Escalate a remote worker question to the user under an optimistic version lock. */
const escalateRemoteQuestion = Effect.fn("mcp.escalateRemoteQuestion")(function* (
  sql: SqlClient.SqlClient,
  attemptId: WorkAttemptId,
  requestId: RuntimeRequestId,
) {
  const storageReturnId = remoteReturnStorageId(attemptId, requestId);
  const events = Option.getOrUndefined(yield* Effect.serviceOption(OrchestrationEventStore));
  // Optimistic version lock: a concurrent reconcile may rewrite remote_run_json.
  const escalated = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        for (let tries = 0; tries < 5; tries++) {
          const current = yield* readWorkAttemptInTx(attemptId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
          if (current === undefined || current.phase === "result_committed") return false;
          const base = current.remoteRun;
          if (
            !(base?.pendingInteractions ?? []).some(
              (candidate) =>
                candidate.returnId === requestId &&
                candidate.kind === "question" &&
                candidate.audience === "bot",
            )
          ) {
            return false;
          }
          const nextRun =
            base == null
              ? null
              : {
                  ...base,
                  ...(base.pendingInteractions === undefined
                    ? {}
                    : {
                        pendingInteractions: base.pendingInteractions.map((candidate) =>
                          candidate.returnId === requestId
                            ? { ...candidate, audience: "user" as const }
                            : candidate,
                        ),
                      }),
                };
          const nextJson =
            nextRun === null
              ? null
              : yield* encodeRemoteRunJson(nextRun).pipe(Effect.mapError(unavailable));
          const updated = yield* sql`
                  UPDATE exodus_work_attempts
                  SET remote_run_json = ${nextJson}, version = version + 1
                  WHERE attempt_id = ${attemptId} AND phase <> 'result_committed'
                    AND version = ${current.version}
                  RETURNING attempt_id
                `;
          if (updated.length === 0) continue;
          yield* sql`
                  UPDATE exodus_remote_worker_returns
                  SET audience = 'user'
                  WHERE return_id = ${storageReturnId} AND attempt_id = ${attemptId}
                `;
          const stored = yield* readWorkAttemptInTx(attemptId).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          );
          if (events !== undefined && stored !== undefined) {
            yield* events.appendExodusEvents([
              {
                eventId: EventId.make(uuidV4Unsafe()),
                requestId: null,
                occurredAt: DateTime.formatIso(yield* DateTime.now),
                change: workAttemptChange(stored),
              },
            ]);
          }
          return true;
        }
        return false;
      }),
    )
    .pipe(Effect.mapError(unavailable));
  if (!escalated) return yield* workerQuestionDenied;
  if (events !== undefined) yield* events.notifyExodusCommitted;
  return { sequence: NonNegativeInt.make(0) };
});

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  exodus_thread_search: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { caller, scope } = yield* readCaller();
      const projectId = input.projectId ?? caller?.projectId ?? undefined;
      if (projectId !== undefined) {
        yield* authorizeMcpTarget(
          scope,
          input.projectId === undefined && caller !== undefined
            ? { projectId, threadId: caller.id }
            : { projectId },
        );
      }
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { matches } = yield* threadSearch
        .searchThreads({ ...input, projectId })
        .pipe(Effect.mapError(unavailable));
      const visible = yield* Effect.filter(matches, (match) =>
        isMcpTargetVisible(scope, { projectId: match.projectId, threadId: match.threadId }),
      );
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: visible.map((match) => ({
          ...match,
          link: McpInvocationContext.threadLinkFor(scope, match.threadId, match.title),
        })),
      };
    }),
  ),
  exodus_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId, input.targetThreadId],
      (input) =>
        Effect.gen(function* () {
          const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
          const { threads, projection } = yield* readThread(input.threadId);
          const commandId = yield* newCommandId();
          if (input.action === "merge_back") {
            const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
            yield* readThread(targetThreadId);
            const result = yield* threads
              .dispatch({
                type: "thread.merge_back",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId };
          }
          const targetThreadId = ThreadId.make(`${commandId}:fork`);
          const result = yield* threads
            .dispatch({
              type: "thread.fork",
              commandId,
              sourceThreadId: projection.thread.id,
              targetThreadId,
              sourcePoint,
              ...(input.title === undefined ? {} : { title: input.title }),
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence, targetThreadId };
        }),
    ),
  ),
  exodus_thread_configure: McpToolAccess.either(
    (input) => input.modelSelection === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const modelSelection = yield* required(input.modelSelection, "modelSelection");
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
        const result = yield* threads
          .dispatch({ type, threadId: thread.id, commandId: yield* newCommandId(), modelSelection })
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  exodus_pending_request: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const context = yield* readPendingRequestThread(input.threadId, input.action !== "list");
        if (input.action === "list") {
          if (context === undefined) return { requestIds: [] };
          if (context.kind === "remote") {
            return {
              requestIds: (context.attempt.remoteRun?.pendingInteractions ?? [])
                .filter((item) => item.kind === "question" && item.audience === "bot")
                .map((item) => RuntimeRequestId.make(item.returnId)),
            };
          }
          return {
            requestIds: context.projection.runtimeRequests
              .filter(
                (request) =>
                  request.kind === "user_input" &&
                  request.status === "pending" &&
                  (context.origin === undefined || request.escalatedToUserAt == null),
              )
              .map((request) => request.id),
          };
        }
        if (context === undefined) return yield* workerQuestionDenied;
        const requestId = yield* required(input.requestId, "requestId");
        if (context.kind === "remote") {
          const item = (context.attempt.remoteRun?.pendingInteractions ?? []).find(
            (candidate) =>
              candidate.returnId === requestId &&
              candidate.kind === "question" &&
              candidate.audience === "bot",
          );
          if (item === undefined) return yield* workerQuestionDenied;
          return {
            requestId,
            questions: [
              {
                id: item.returnId,
                header: "Remote worker question",
                question: item.prompt,
                options: [],
                allowCustomAnswer: true,
                required: true,
              },
            ],
          };
        }
        const { item } = yield* readQuestion(context, requestId);
        return { requestId, questions: item.questions };
      }),
    ),
    McpToolAccess.writesThreads(
      () => [],
      Effect.fn("mcp.writePendingRequest")(function* (
        input: Tool.Parameters<typeof ThreadToolkit.tools.exodus_pending_request>,
      ) {
        const requestId = yield* required(input.requestId, "requestId");
        const context = yield* readPendingRequestThread(input.threadId, true);
        if (context === undefined) return yield* workerQuestionDenied;
        if (context.kind === "remote") {
          if (input.action === "escalate") {
            return yield* escalateRemoteQuestion(context.sql, context.attempt.attemptId, requestId);
          }
          const answers = yield* required(input.answers, "answers");
          yield* answerRemoteWorkerAttempt({
            workItemId: context.attempt.workItemId,
            attemptId: context.attempt.attemptId,
            childThreadId: context.attempt.childThreadId,
            runtimeRequestId: requestId,
            response: { kind: "user_input", answers },
            answeredBy: {
              kind: "bot",
              botId: context.origin.botId,
            },
          }).pipe(
            Effect.provideService(SqlClient.SqlClient, context.sql),
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, context.origin),
            Effect.mapError((error) =>
              error._tag === "target_invalidated" ? workerQuestionDenied : unavailable(),
            ),
          );
          return { sequence: NonNegativeInt.make(0) };
        }
        const { thread } = context.projection;
        if (thread.id !== context.caller?.id) {
          yield* assertTargetWithinLimits(context.limits, thread);
          yield* assertSameLink(context, thread);
        }
        const common = { threadId: thread.id, commandId: yield* newCommandId(), requestId };
        let command: Parameters<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>[0];
        if (input.action === "escalate") {
          if (
            context.origin === undefined ||
            !context.projection.runtimeRequests.some(
              (request) =>
                request.id === requestId &&
                request.kind === "user_input" &&
                request.status === "pending",
            )
          ) {
            return yield* workerQuestionDenied;
          }
          command = escalateWorkerQuestion({ ...common, reason: input.reason });
        } else {
          const { request } = yield* readQuestion(context, requestId);
          if (context.origin !== undefined && request.escalatedToUserAt != null) {
            return yield* workerQuestionDenied;
          }
          command = {
            ...common,
            type: "runtime-request.respond",
            answers: yield* required(input.answers, "answers"),
          };
        }
        const result = yield* context.threads
          .dispatch(command)
          .pipe(
            Effect.provideService(RuntimeRequestActor, "agent"),
            Effect.provideService(RuntimeRequestBotActor, context.origin),
            Effect.mapError(dispatchFailure),
          );
        return { sequence: result.sequence };
      }),
    ),
  ),
  exodus_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
          expectedRunId: scope.thread.execution?.runId,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  // The agent wrote the value, so it is told what in it did not fit.
                  message:
                    error.cause instanceof Error
                      ? `${error.message}\n${error.cause.message.slice(0, 2000)}`
                      : error.message,
                })
              : unavailable(),
          ),
        );
    }),
  ),
  exodus_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection: queued } = yield* readThread(input.threadId, ["runs"], {
          runStatuses: ["queued"],
        });
        const projections = yield* ProjectionStoreV2;
        const messages = yield* projections
          .getMessagesById(
            queued.thread.id,
            queued.runs.map((run) => run.userMessageId),
          )
          .pipe(Effect.mapError(unavailable));
        const projection = { runs: queued.runs, messages: [...messages.values()] };
        if (input.action === "list") {
          const runs = queuedRunsInDeliveryOrder(projection);
          const cursor = input.cursor ?? 0;
          const end = cursor + (input.limit ?? 20);
          return {
            items: runs.slice(cursor, end).flatMap((run) => {
              const entry = queueEntry(projection, run.id, 1000);
              return entry === undefined ? [] : [entry];
            }),
            nextCursor: end < runs.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        return (
          queueEntry(projection, queuedRunId, 16000) ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        const expectedRevision = yield* required(input.expectedRevision, "expectedRevision");
        switch (input.action) {
          case "edit": {
            const text = yield* required(input.text, "text");
            if (isProviderSignOutPrompt({ text, attachments: [] })) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "A queued message cannot be edited into a provider sign-out.",
              });
            }
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.edit",
              runId,
              expectedRevision,
              text,
            }));
          }
          case "promote_to_steer": {
            const targetRunId = yield* required(input.targetRunId, "targetRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
              expectedRevision,
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
              expectedRevision,
            }));
        }
      }),
    ),
  ),
  exodus_thread_organize: writesThread((input) =>
    Effect.gen(function* () {
      const { threads, projection, caller } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      if (input.action === "settle") {
        return yield* threads
          .settleThread({ ...common, byOwnAgent: caller?.id === projection.thread.id })
          .pipe(Effect.mapError(dispatchFailure));
      }
      let command: ThreadCommand | ThreadOrganizationWrite | ThreadRetentionCommand;
      switch (input.action) {
        case "snooze":
          if (input.snoozedUntil === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "snooze requires snoozedUntil.",
            });
          }
          command = { ...common, type: "thread.snooze", snoozedUntil: input.snoozedUntil };
          break;
        case "unsnooze":
        case "unsettle":
          command = { ...common, type: `thread.${input.action}`, reason: "user" };
          break;
        case "mark_unread":
          command = { ...common, type: "thread.mark-unread" };
          break;
        case "pin": {
          // Always send a key, as the client does: the reducer ignores it for a
          // thread that is already pinned, and a projection read before this
          // command can be stale if an unpin commits in between.
          const orderKey = yield* topOfPinnedRunKey(threads);
          command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
          break;
        }
        default:
          command = { ...common, type: `thread.${input.action}` };
      }
      const result = yield* (
        isThreadOrganizationWrite(command)
          ? threads.writeThreadOrganization(command)
          : isThreadRetentionCommand(command)
            ? threads.writeThreadRetention(command)
            : threads.dispatch(command)
      ).pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
});
