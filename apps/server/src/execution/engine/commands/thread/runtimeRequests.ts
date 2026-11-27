import {
  MessageId,
  TrimmedNonEmptyString,
  TurnItemId,
  type ProviderSessionId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  runtimeResponseMessageId,
  workerResponseDispatchModel,
} from "../../../binding/executionDispatch.ts";
import { SourceAuthorization } from "../../../../access/disclosure/SourceAuthorization.ts";
import type * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent, nextTurnItemOrdinalForProjection } from "../router/context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

export type RuntimeRequestResponseActor = "user" | "agent" | "system";

export const RuntimeRequestActor = Context.Reference<RuntimeRequestResponseActor>(
  "@exodus/server/execution/engine/commands/thread/runtimeRequests/RuntimeRequestActor",
  { defaultValue: () => "user" },
);

export const hasEphemeralWorkerExecutionBinding = Effect.fn(
  "Orchestrator.hasEphemeralWorkerExecutionBinding",
)(function* (threadId: ThreadId) {
  const authorization = yield* Effect.serviceOption(SourceAuthorization);
  if (Option.isSome(authorization) && authorization.value.isWorkerThread !== undefined) {
    return yield* authorization.value.isWorkerThread(threadId);
  }
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return false;
  const hasTable = yield* sql.value<{ readonly present: number }>`
    SELECT 1 AS present
    FROM sqlite_master
    WHERE type = 'table' AND name = 'exodus_execution_bindings'
    LIMIT 1
  `;
  if (hasTable.length === 0) return false;
  const rows = yield* sql.value<{ readonly present: number }>`
    SELECT 1 AS present
    FROM exodus_execution_bindings
    WHERE thread_id = ${threadId} AND kind = 'ephemeral_worker'
    LIMIT 1
  `;
  return rows.length > 0;
});

export const isNonWakingWorkerSubagent = (input: {
  readonly childThreadId: ThreadId;
  readonly forkedFrom: OrchestrationV2AppThread["forkedFrom"];
  readonly parentSubagents: ReadonlyArray<
    Pick<OrchestrationV2Subagent, "id" | "origin" | "completionWake" | "childThreadId">
  >;
  readonly taskIds?: Iterable<string>;
}) => {
  const forkedTaskId = input.forkedFrom?.type === "node" ? input.forkedFrom.nodeId : undefined;
  const taskIdSet = input.taskIds === undefined ? undefined : new Set(input.taskIds);
  return input.parentSubagents.some(
    (candidate) =>
      candidate.origin === "app_owned" &&
      candidate.completionWake === "never" &&
      (candidate.id === forkedTaskId ||
        candidate.childThreadId === input.childThreadId ||
        taskIdSet?.has(candidate.id) === true),
  );
};

const isMessageQuestionAnswer = Schema.is(
  Schema.Union([TrimmedNonEmptyString, Schema.NonEmptyArray(TrimmedNonEmptyString)]),
);

const UserInputAnswersRecord = Schema.Record(
  Schema.String,
  Schema.Union([
    Schema.String,
    Schema.Array(Schema.String),
    Schema.Struct({ answers: Schema.Array(Schema.String) }),
  ]),
);

// Validate before resolving the request: adapters may otherwise coerce unusable answers.
const decodeUserInputAnswers = Schema.decodeUnknownEffect(UserInputAnswersRecord);

function normalizeDecodedUserInputAnswers(decoded: typeof UserInputAnswersRecord.Type) {
  return Object.fromEntries(
    Object.entries(decoded).map(([questionId, answer]) => [
      questionId,
      typeof answer === "object" && "answers" in answer ? answer.answers : answer,
    ]),
  );
}

function areJsonValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => areJsonValuesEqual(item, right[index]))
    );
  }
  const leftKeys = Object.keys(left).filter(
    (key) => (left as Record<string, unknown>)[key] !== undefined,
  );
  const rightKeys = Object.keys(right).filter(
    (key) => (right as Record<string, unknown>)[key] !== undefined,
  );
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        areJsonValuesEqual(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    )
  );
}

function normalizeAttachmentsRecord(
  value: Record<string, ReadonlyArray<unknown>> | undefined,
): Record<string, ReadonlyArray<unknown>> | undefined {
  if (value === undefined) return undefined;
  return Object.keys(value).length === 0 ? undefined : value;
}

function isSameResolvedRuntimeResponse(
  runtimeRequest: OrchestrationV2RuntimeRequest,
  item: OrchestrationV2TurnItem | undefined,
  command: Pick<
    Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
    "decision" | "feedback" | "attachmentsByQuestionId"
  >,
  normalizedAnswers: unknown,
): boolean {
  if ((runtimeRequest.decision ?? undefined) !== command.decision) return false;
  if ((runtimeRequest.feedback ?? undefined) !== command.feedback) return false;
  const existingAnswers = runtimeRequest.answers;
  const answersMatch =
    (existingAnswers === undefined && normalizedAnswers === undefined) ||
    (existingAnswers !== undefined &&
      normalizedAnswers !== undefined &&
      areJsonValuesEqual(existingAnswers, normalizedAnswers));
  if (!answersMatch) return false;
  const existingAttachments =
    item?.type === "user_input_request" ? item.questionAnswer?.attachmentsByQuestionId : undefined;
  return areJsonValuesEqual(
    normalizeAttachmentsRecord(existingAttachments),
    normalizeAttachmentsRecord(command.attachmentsByQuestionId),
  );
}

const RUNTIME_REQUEST_DELIVERY_FAILED_MESSAGE =
  "Exodus could not confirm that your answer reached the agent. If the run stays stuck, stop it and try again.";

export interface RuntimeRequestCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerSessions: ProviderSessionManagerV2["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly dispatchMessage: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) => Effect.Effect<unknown, OrchestratorV2Error>;
  readonly recordSubagentFollowup: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
}

const enforceHumanOnlyWorkerActor = Effect.fn("Orchestrator.enforceHumanOnlyWorkerActor")(
  function* (
    projectionStore: ProjectionStoreV2["Service"],
    thread: OrchestrationV2AppThread,
    nodeRunId: RunId | null | undefined,
    command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
  ) {
    let humanOnly = workerResponseDispatchModel(command) !== undefined;
    if (!humanOnly && thread.lineage.parentThreadId !== null) {
      let runTaskId: string | undefined;
      if (nodeRunId !== undefined && nodeRunId !== null) {
        const childRecords = yield* projectionStore
          .getThreadRecords(thread.id, ["runs"], { runIds: [nodeRunId] })
          .pipe(mapProjectionError(thread.id));
        runTaskId = childRecords.runs.find((run) => run.id === nodeRunId)?.delegatedTaskId;
      }
      const parentRecords = yield* projectionStore
        .getThreadRecords(thread.lineage.parentThreadId, ["subagents"])
        .pipe(mapProjectionError(thread.lineage.parentThreadId));
      humanOnly = isNonWakingWorkerSubagent({
        childThreadId: thread.id,
        forkedFrom: thread.forkedFrom,
        parentSubagents: parentRecords.subagents,
        ...(runTaskId === undefined ? {} : { taskIds: [runTaskId] }),
      });
    }
    if (!humanOnly) {
      humanOnly = yield* hasEphemeralWorkerExecutionBinding(thread.id).pipe(
        mapProjectionError(thread.id),
      );
    }
    if (!humanOnly) return;
    const actor = yield* RuntimeRequestActor;
    const modeLimit = yield* DispatchModeLimit;
    const commandActor = (command as { readonly createdBy?: unknown }).createdBy;
    if (
      actor !== "user" ||
      modeLimit !== undefined ||
      (commandActor !== undefined && commandActor !== "user")
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Only a human user can answer runtime requests for a worker thread.",
      });
    }
  },
);

export const isIdenticalResolvedReplay = Effect.fn("Orchestrator.isIdenticalResolvedReplay")(
  function* (
    runtimeRequest: OrchestrationV2RuntimeRequest,
    item: OrchestrationV2TurnItem | undefined,
    command: Pick<
      Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
      "decision" | "feedback" | "answers" | "attachmentsByQuestionId"
    >,
  ) {
    if (runtimeRequest.status !== "resolved") return false;
    let replayAnswers: unknown = command.answers;
    if (runtimeRequest.kind === "user_input" && command.answers !== undefined) {
      const decoded = yield* Effect.result(decodeUserInputAnswers(command.answers));
      if (Result.isFailure(decoded)) return false;
      replayAnswers = normalizeDecodedUserInputAnswers(decoded.success);
    }
    return isSameResolvedRuntimeResponse(runtimeRequest, item, command, replayAnswers);
  },
);

const canSteerRuntimeResponse = Effect.fn("Orchestrator.canSteerRuntimeResponse")(function* (
  providerSessions: ProviderSessionManagerV2["Service"],
  providerSessionId: ProviderSessionId,
  command: Extract<OrchestrationV2Command, { type: "runtime-request.respond" }>,
) {
  const session = yield* providerSessions.get(providerSessionId).pipe(mapDispatchError(command));
  return (
    Option.isSome(session) &&
    session.value.providerSession.capabilities.turns.supportsActiveSteering
  );
});

export function makeRuntimeRequestCommands(deps: RuntimeRequestCommandDeps) {
  const { projectionStore, idAllocator, serverSettings, dispatchMessage, recordSubagentFollowup } =
    deps;

  const dispatchRuntimeRequestRespond = Effect.fn("Orchestrator.dispatchRuntimeRequestRespond")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "runtime-request.respond" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const context = yield* projectionStore
        .getRuntimeResponseContext(command.threadId, command.requestId)
        .pipe(mapProjectionError(command.threadId));
      const runtimeRequest = context.request;
      if (runtimeRequest === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} was not found.`,
        });
      }
      const thread = yield* projectionStore
        .getThread(command.threadId)
        .pipe(mapProjectionError(command.threadId));
      const requestNode = context.node;
      yield* enforceHumanOnlyWorkerActor(projectionStore, thread, requestNode?.runId, command);
      if (yield* isIdenticalResolvedReplay(runtimeRequest, context.item, command)) {
        return true as const;
      }
      if (runtimeRequest.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Runtime request ${command.requestId} is ${runtimeRequest.status}.`,
        });
      }
      if (runtimeRequest.responseCapability.type === "not_resumable") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: runtimeRequest.responseCapability.reason,
        });
      }
      if (
        command.feedback !== undefined &&
        (runtimeRequest.responseCapability.type !== "live" ||
          !runtimeRequest.responseCapability.supportsFeedback ||
          runtimeRequest.kind === "user_input" ||
          command.decision !== "decline" ||
          !command.feedback.trim())
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "Feedback requires a live approval that supports it and a decline decision.",
        });
      }
      const providerSessionId =
        runtimeRequest.responseCapability.type === "live"
          ? runtimeRequest.responseCapability.providerSessionId
          : null;
      const providerSession = context.session;
      if (providerSessionId !== null && providerSession === undefined) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: `Provider session ${providerSessionId} was not found.`,
        });
      }
      let answers = command.answers;
      if (runtimeRequest.kind === "user_input" && answers !== undefined) {
        const decoded = yield* decodeUserInputAnswers(answers).pipe(mapDispatchError(command));
        answers = normalizeDecodedUserInputAnswers(decoded);
      }

      const approvalTurnItem = context.item;
      const resolvedNodeStatus =
        command.decision === "decline" || command.decision === "cancel"
          ? ("cancelled" as const)
          : ("completed" as const);
      const replies: string[] = [];
      if (
        runtimeRequest.responseCapability.type === "message" &&
        resolvedNodeStatus !== "cancelled"
      ) {
        if (approvalTurnItem?.type !== "user_input_request") {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The question for this request was not found.",
          });
        }
        const settings = yield* serverSettings.getSettings.pipe(Effect.orDie);
        if (
          !resolveProjectProviderInstanceEnabled(
            settings,
            thread.projectId,
            workerResponseDispatchModel(command)?.instanceId ?? thread.providerInstanceId,
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "The provider for this project is disabled.",
          });
        }
        const questionIds = new Set(approvalTurnItem.questions.map((question) => question.id));
        if (
          !Object.entries(answers ?? {}).every(
            ([questionId, answer]) =>
              questionIds.has(questionId) || isMessageQuestionAnswer(answer),
          )
        ) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Answer each question before sending.",
          });
        }
        for (const question of approvalTurnItem.questions) {
          const answer = answers?.[question.id];
          const answered = isMessageQuestionAnswer(answer);
          // Clients send "" for a skipped optional question, such as an attachment-only answer.
          if (!answered && question.required === false) continue;
          if (!answered) {
            return yield* new OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Answer each question before sending.",
            });
          }
          const text = typeof answer === "string" ? answer : answer.join(", ");
          replies.push(`${question.question}\n${text.trim()}`);
        }
        if (replies.length === 0) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Enter an answer before sending.",
          });
        }
      }

      const now = yield* DateTime.now;
      const resolvedRequest = {
        ...runtimeRequest,
        status: "resolved" as const,
        resolvedAt: now,
        ...(command.decision === undefined ? {} : { decision: command.decision }),
        ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
        ...(answers === undefined ? {} : { answers }),
      };
      const emitEvent = emitCommandEvent(idAllocator, events, command);
      if (command.feedback !== undefined) {
        const messageId = MessageId.make(`approval-feedback:${command.requestId}`);
        // Record the reply for every client without dispatching a prompt to the parent agent.
        yield* emitEvent({
          type: "message.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: messageId,
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            role: "user",
            text: command.feedback,
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "server",
            createdAt: now,
            updatedAt: now,
          },
        });
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
          nodeId: runtimeRequest.nodeId,
          occurredAt: now,
          payload: {
            id: idAllocator.derive.userTurnItem({ messageId }),
            threadId: command.threadId,
            runId: requestNode?.runId ?? null,
            nodeId: runtimeRequest.nodeId,
            providerThreadId:
              context.item?.providerThreadId ?? requestNode?.providerThreadId ?? null,
            providerTurnId: runtimeRequest.providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: yield* projectionStore
              .getNextTurnItemOrdinal(command.threadId)
              .pipe(mapProjectionError(command.threadId)),
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            type: "user_message",
            messageId,
            inputIntent: "steer",
            text: command.feedback,
            attachments: [],
            createdBy: "user",
            creationSource: "server",
          },
        });
      }
      yield* emitEvent({
        type: "runtime-request.updated",
        threadId: command.threadId,
        ...(requestNode?.runId == null ? {} : { runId: requestNode.runId }),
        nodeId: runtimeRequest.nodeId,
        ...(providerSession === undefined
          ? {}
          : {
              driver: providerSession.driver,
              providerInstanceId: providerSession.providerInstanceId,
            }),
        occurredAt: now,
        payload: resolvedRequest,
      });
      if (requestNode !== undefined) {
        yield* emitEvent({
          type: "node.updated",
          threadId: command.threadId,
          ...(requestNode.runId === null ? {} : { runId: requestNode.runId }),
          nodeId: requestNode.id,
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...requestNode,
            status: resolvedNodeStatus,
            completedAt: now,
          },
        });
      }

      if (approvalTurnItem !== undefined) {
        yield* emitEvent({
          type: "turn-item.updated",
          threadId: command.threadId,
          ...(approvalTurnItem.runId === null ? {} : { runId: approvalTurnItem.runId }),
          ...(approvalTurnItem.nodeId === null ? {} : { nodeId: approvalTurnItem.nodeId }),
          ...(providerSession === undefined
            ? {}
            : {
                driver: providerSession.driver,
                providerInstanceId: providerSession.providerInstanceId,
              }),
          occurredAt: now,
          payload: {
            ...approvalTurnItem,
            ...(approvalTurnItem.type === "user_input_request" && answers !== undefined
              ? {
                  questionAnswer: {
                    requestId: command.requestId,
                    answers,
                    attachmentsByQuestionId: command.attachmentsByQuestionId ?? {},
                    questionTextById: Object.fromEntries(
                      approvalTurnItem.questions.map((question) => [
                        question.id,
                        question.question,
                      ]),
                    ),
                  },
                }
              : {}),
            status: resolvedNodeStatus,
            completedAt: now,
            updatedAt: now,
          },
        });
      }
      if (runtimeRequest.responseCapability.type === "message") {
        if (resolvedNodeStatus === "cancelled") return;
        const modelSelection = workerResponseDispatchModel(command);
        let dispatchMode: Extract<
          OrchestrationV2Command,
          { type: "message.dispatch" }
        >["dispatchMode"] = { type: "queue_after_active" };
        if (modelSelection === undefined) {
          const { run, providerThread, providerTurn } = yield* projectionStore
            .getRunningTurnContext(command.threadId)
            .pipe(mapDispatchError(command));
          if (
            run &&
            providerTurn &&
            providerThread?.providerSessionId &&
            (yield* canSteerRuntimeResponse(
              deps.providerSessions,
              providerThread.providerSessionId,
              command,
            ))
          ) {
            dispatchMode = { type: "steer_active", targetRunId: run.id };
          }
        }
        const answer = {
          type: "message.dispatch" as const,
          commandId: command.commandId,
          threadId: command.threadId,
          messageId: runtimeResponseMessageId(command.requestId),
          text: replies.join("\n\n"),
          attachments: [],
          createdBy: "user" as const,
          creationSource: "server" as const,
          dispatchMode,
          ...(modelSelection === undefined ? {} : { modelSelection }),
        };
        yield* dispatchMessage(answer, events, effects);
        if (modelSelection === undefined) {
          yield* recordSubagentFollowup(answer, events).pipe(mapDispatchError(answer));
        }
        return;
      }
      if (providerSessionId === null) return;
      if (runtimeRequest.kind === "user_input" && resolvedNodeStatus === "completed") {
        if (thread.snoozedUntil != null) {
          yield* emitEvent({
            type: "thread.unsnoozed",
            threadId: command.threadId,
            providerInstanceId: thread.providerInstanceId,
            occurredAt: now,
            payload: { ...thread, snoozedUntil: null, snoozedAt: null, updatedAt: now },
          });
        }
      }
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:runtime-request.respond:${command.requestId}`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "runtime-request.respond",
            providerSessionId,
            requestId: command.requestId,
            ...(command.decision === undefined ? {} : { decision: command.decision }),
            ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
            ...(answers === undefined ? {} : { answers }),
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    },
  );

  /**
   * Respond resolves the request before delivery, and a failed delivery cannot
   * tell whether the provider is still waiting, so the answer stays recorded and
   * the timeline shows the failure instead of a run spinning with no question.
   */
  const dispatchRuntimeRequestDeliveryFail = Effect.fn(
    "Orchestrator.dispatchRuntimeRequestDeliveryFail",
  )(function* (
    command: Extract<
      OrchestrationV2InternalCommand,
      { readonly type: "runtime-request.delivery.fail" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapDispatchError(command));
    if (thread.deletedAt !== null) return;
    const node = (yield* projectionStore
      .getRuntimeResponseContext(command.threadId, command.requestId)
      .pipe(mapDispatchError(command))).node;
    if (node === undefined) return;
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "turn-item.updated",
      threadId: command.threadId,
      ...(node.runId === null ? {} : { runId: node.runId }),
      nodeId: node.id,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: {
        id: TurnItemId.make(`turn-item:runtime-request-delivery-failure:${command.requestId}`),
        threadId: command.threadId,
        runId: node.runId,
        nodeId: node.id,
        providerThreadId: node.providerThreadId,
        providerTurnId: node.providerTurnId,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: yield* nextTurnItemOrdinalForProjection(projectionStore, { thread }),
        status: "failed",
        title: "Answer delivery not confirmed",
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "error",
        failure: {
          class: "transport_error",
          message: RUNTIME_REQUEST_DELIVERY_FAILED_MESSAGE,
          code: null,
          retryable: null,
        },
      },
    });
  });

  const dispatchThreadUserInputDismiss = Effect.fn("Orchestrator.dispatchThreadUserInputDismiss")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "thread.user-input.dismiss" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const request = yield* projectionStore
        .getRuntimeRequest(command.threadId, command.requestId)
        .pipe(mapProjectionError(command.threadId));
      if (request === undefined || request.status !== "pending") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question has already been answered.",
        });
      }
      if (request.kind !== "user_input" || request.responseCapability.type !== "message") {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "This question needs an answer. Answer it or stop the turn.",
        });
      }
      yield* dispatchRuntimeRequestRespond(
        {
          type: "runtime-request.respond",
          commandId: command.commandId,
          threadId: command.threadId,
          requestId: command.requestId,
          decision: "cancel",
        },
        events,
        effects,
      );
    },
  );

  return {
    dispatchRuntimeRequestRespond,
    dispatchRuntimeRequestDeliveryFail,
    dispatchThreadUserInputDismiss,
  };
}
