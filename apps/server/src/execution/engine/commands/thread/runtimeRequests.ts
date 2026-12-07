import {
  MessageId,
  TrimmedNonEmptyString,
  TurnItemId,
  type BindingId,
  type BotId,
  type RunId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2ConversationMessage,
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  RuntimeRequestAnswerActor,
} from "@exodus/contracts/execution";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  hasEphemeralWorkerExecutionBinding,
  isNonWakingWorkerSubagent,
  isWorkerQuestionOrigin,
  runtimeResponseMessageId,
  RuntimeRequestActor,
  RuntimeRequestBotActor,
  workerQuestionEscalation,
  workerOverrideMessageId,
  workerResponseDispatchModel,
} from "../../../binding/executionDispatch.ts";
import { questionWakeMessageId } from "../../../binding/systemWakeSnapshot.ts";
import type * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import { decodeMessagePayload } from "../../projection/codecs.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import { emitCommandEvent, nextTurnItemOrdinalForProjection } from "../router/context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

type RuntimeResponse = Extract<OrchestrationV2Command, { type: "runtime-request.respond" }>;

export { hasEphemeralWorkerExecutionBinding, isNonWakingWorkerSubagent, RuntimeRequestActor };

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
  command: Pick<RuntimeResponse, "decision" | "feedback" | "attachmentsByQuestionId">,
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
  readonly cancelQueuedRun: (
    command: Extract<OrchestrationV2Command, { readonly type: "queued-run.cancel" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
}

const enforceHumanOnlyWorkerActor = Effect.fn("Orchestrator.enforceHumanOnlyWorkerActor")(
  function* (
    projectionStore: ProjectionStoreV2["Service"],
    thread: OrchestrationV2AppThread,
    nodeRunId: RunId | null | undefined,
    command: RuntimeResponse,
    request: OrchestrationV2RuntimeRequest,
  ): Effect.fn.Return<RuntimeRequestAnswerActor | undefined, OrchestratorV2Error> {
    let worker = workerResponseDispatchModel(command) !== undefined;
    if (!worker && thread.lineage.parentThreadId !== null) {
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
      worker = isNonWakingWorkerSubagent({
        childThreadId: thread.id,
        forkedFrom: thread.forkedFrom,
        parentSubagents: parentRecords.subagents,
        ...(runTaskId === undefined ? {} : { taskIds: [runTaskId] }),
      });
    }
    if (!worker) {
      worker = yield* hasEphemeralWorkerExecutionBinding(thread.id).pipe(
        mapProjectionError(thread.id),
      );
    }
    if (!worker) return;
    const actor = yield* RuntimeRequestActor;
    const modeLimit = yield* DispatchModeLimit;
    const bot = yield* RuntimeRequestBotActor;
    const commandActor = (command as { readonly createdBy?: unknown }).createdBy;
    if (
      actor === "user" &&
      modeLimit === undefined &&
      bot === undefined &&
      command.answeredBy?.kind !== "bot" &&
      (commandActor === undefined || commandActor === "user")
    ) {
      return { kind: "user" };
    }
    if (
      request.kind === "user_input" &&
      actor === "agent" &&
      bot !== undefined &&
      thread.lineage.parentThreadId === bot.threadId &&
      thread.lineage.relationshipToParent === "subagent" &&
      command.decision === undefined &&
      command.feedback === undefined &&
      (request.escalatedToUserAt == null || workerQuestionEscalation in command) &&
      (yield* isWorkerQuestionOrigin(thread.id, bot).pipe(mapProjectionError(thread.id)))
    ) {
      return { kind: "bot", botId: bot.botId };
    }
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: request.kind === "user_input"
        ? "Only a human user or the dispatching Bot can answer this Worker question."
        : "Only a human user can answer runtime requests for a worker thread.",
    });
  },
);

const recordWorkerQuestionEscalation = Effect.fn("Orchestrator.recordWorkerQuestionEscalation")(
  function* (
    deps: RuntimeRequestCommandDeps,
    command: RuntimeResponse,
    parentThreadId: ThreadId | null,
    request: OrchestrationV2RuntimeRequest,
    nodeRunId: RunId | null | undefined,
    answeredBy: RuntimeRequestAnswerActor | undefined,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    if (request.kind !== "user_input" || request.status !== "pending" || answeredBy?.kind !== "bot") {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: "Only the dispatching Bot can escalate a pending Worker question.",
      });
    }
    if (request.escalatedByBotId === answeredBy.botId && request.escalatedToUserAt != null) {
      return true as const;
    }
    const now = yield* DateTime.now;
    const reason = (command as RuntimeResponse & {
      readonly [workerQuestionEscalation]?: string | null;
    })[workerQuestionEscalation];
    yield* emitCommandEvent(deps.idAllocator, events, command)({
      type: "runtime-request.updated",
      threadId: command.threadId,
      ...(nodeRunId == null ? {} : { runId: nodeRunId }),
      nodeId: request.nodeId,
      occurredAt: now,
      payload: {
        ...request,
        escalatedToUserAt: DateTime.formatIso(now),
        escalatedByBotId: answeredBy.botId,
        escalationReason: reason ?? null,
      },
    });
    if (parentThreadId === null) return;
    // The response holds the parent lock so resuming the queue cannot overtake this cancellation.
    const { runs } = yield* deps.projectionStore
      .getThreadRecords(parentThreadId, ["runs"])
      .pipe(mapProjectionError(parentThreadId));
    const messageId = questionWakeMessageId(parentThreadId, request.id);
    const wake = runs.find((run) => run.status === "queued" && run.userMessageId === messageId);
    if (wake === undefined) return;
    yield* deps.cancelQueuedRun(
      {
        type: "queued-run.cancel",
        commandId: command.commandId,
        threadId: parentThreadId,
        runId: wake.id,
        expectedRevision: wake.queueRevision ?? 0,
      },
      events,
    );
  },
);

export const isIdenticalResolvedReplay = Effect.fn("Orchestrator.isIdenticalResolvedReplay")(
  function* (
    runtimeRequest: OrchestrationV2RuntimeRequest,
    item: OrchestrationV2TurnItem | undefined,
    command: Pick<RuntimeResponse, "decision" | "feedback" | "answers" | "attachmentsByQuestionId">,
    humanWorkerThreadId?: ThreadId,
  ) {
    if (runtimeRequest.status !== "resolved") return false;
    let replayAnswers: unknown = command.answers;
    if (runtimeRequest.kind === "user_input" && command.answers !== undefined) {
      const decoded = yield* Effect.result(decodeUserInputAnswers(command.answers));
      if (Result.isFailure(decoded)) return false;
      replayAnswers = normalizeDecodedUserInputAnswers(decoded.success);
      if (humanWorkerThreadId !== undefined && runtimeRequest.answeredBy?.kind === "bot") {
        // Do not confuse a new choice that happens to match the original with a replay.
        // Keep the ordering identical to the canonical conversation projection.
        const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
        if (Option.isSome(sql)) {
          const [latest] = yield* sql.value<{ readonly payload: string }>`
            SELECT payload_json AS payload FROM orchestration_v2_projection_messages
            WHERE thread_id = ${humanWorkerThreadId} AND role = 'user'
              AND json_extract(payload_json, '$.createdBy') = 'user'
              AND json_extract(payload_json, '$.creationSource') = 'server'
              AND json_extract(payload_json, '$.workerQuestionOverride.requestId') = ${runtimeRequest.id}
            ORDER BY created_at DESC, message_id DESC LIMIT 1
          `;
          if (latest) {
            const message = yield* decodeMessagePayload(latest.payload);
            return command.decision === undefined && command.feedback === undefined &&
              normalizeAttachmentsRecord(command.attachmentsByQuestionId) === undefined &&
              areJsonValuesEqual(message.workerQuestionOverride?.answers, replayAnswers);
          }
        }
      }
    }
    return isSameResolvedRuntimeResponse(runtimeRequest, item, command, replayAnswers);
  },
);

const formatRuntimeQuestionReplies = Effect.fn("Orchestrator.formatRuntimeQuestionReplies")(
  function* (
    deps: RuntimeRequestCommandDeps,
    command: RuntimeResponse,
    thread: OrchestrationV2AppThread,
    item: OrchestrationV2TurnItem | undefined,
    answers: RuntimeResponse["answers"],
  ) {
    const reject = (cause: string) => new OrchestratorDispatchError({
      commandId: command.commandId, commandType: command.type, cause,
    });
    if (item?.type !== "user_input_request") {
      return yield* reject("The question for this request was not found.");
    }
    const settings = yield* deps.serverSettings.getSettings.pipe(Effect.orDie);
    if (!resolveProjectProviderInstanceEnabled(
      settings,
      thread.projectId,
      workerResponseDispatchModel(command)?.instanceId ?? thread.providerInstanceId,
    )) {
      return yield* reject("The provider for this project is disabled.");
    }
    const questionIds = new Set(item.questions.map((question) => question.id));
    const missingAnswer = "Answer each question before sending.";
    if (!Object.entries(answers ?? {}).every(
      ([questionId, answer]) => questionIds.has(questionId) || isMessageQuestionAnswer(answer),
    )) {
      return yield* reject(missingAnswer);
    }
    const replies: string[] = [];
    for (const question of item.questions) {
      const answer = answers?.[question.id];
      if (!isMessageQuestionAnswer(answer)) {
        // Clients send an empty string for skipped optional questions.
        if (question.required === false) continue;
        return yield* reject(missingAnswer);
      }
      const text = typeof answer === "string" ? answer : answer.join(", ");
      replies.push(`${question.question}\n${text.trim()}`);
    }
    if (replies.length === 0) return yield* reject("Enter an answer before sending.");
    return replies;
  },
);

const dispatchRuntimeResponseMessage = Effect.fn("Orchestrator.dispatchRuntimeResponseMessage")(
  function* (
    deps: RuntimeRequestCommandDeps,
    command: RuntimeResponse,
    replies: ReadonlyArray<string>,
    answeredBy: RuntimeRequestAnswerActor | undefined,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    override?: {
      readonly botId: BotId;
      readonly record: NonNullable<OrchestrationV2ConversationMessage["workerQuestionOverride"]>;
    },
  ) {
    const modelSelection = workerResponseDispatchModel(command);
    let dispatchMode: Extract<
      OrchestrationV2Command,
      { type: "message.dispatch" }
    >["dispatchMode"] = { type: "queue_after_active" };
    if (modelSelection === undefined) {
      const { run, providerThread, providerTurn } = yield* deps.projectionStore
        .getRunningTurnContext(command.threadId)
        .pipe(mapDispatchError(command));
      if (run && providerTurn && providerThread?.providerSessionId) {
        const session = yield* deps.providerSessions
          .get(providerThread.providerSessionId)
          .pipe(mapDispatchError(command));
        if (
          Option.isSome(session) &&
          session.value.providerSession.capabilities.turns.supportsActiveSteering
        ) {
          dispatchMode = { type: "steer_active", targetRunId: run.id };
        }
      }
    }
    const text = replies.join("\n\n");
    const answer = {
      type: "message.dispatch",
      commandId: command.commandId,
      threadId: command.threadId,
      messageId: override === undefined
        ? runtimeResponseMessageId(command.requestId)
        : workerOverrideMessageId(command.commandId),
      text: override !== undefined
        ? `Human override of Bot ${override.botId} answer:\n\n${text}`
        : answeredBy?.kind === "bot"
          ? `Answer from dispatching Bot ${answeredBy.botId}:\n\n${text}`
          : text,
      attachments: [],
      createdBy: answeredBy?.kind === "bot" ? "agent" : "user",
      creationSource: "server",
      dispatchMode,
      ...(modelSelection === undefined ? {} : { modelSelection }),
    } satisfies Extract<OrchestrationV2Command, { type: "message.dispatch" }>;
    yield* deps.dispatchMessage(answer, events, effects);
    if (override !== undefined) {
      // Stamp the actual follow-up in the same event commit. Metadata is not accepted
      // on generic message.dispatch, so a typed or pasted message cannot forge an override.
      yield* Ref.update(events, (batch) =>
        batch.map((event) =>
          event.type === "message.updated" &&
          event.threadId === command.threadId &&
          event.payload.id === answer.messageId
            ? { ...event, payload: { ...event.payload, workerQuestionOverride: override.record } }
            : event,
        ),
      );
    }
    if (modelSelection === undefined) {
      yield* deps.recordSubagentFollowup(answer, events).pipe(mapDispatchError(answer));
    }
  },
);

// Native message-mode answers on Main need the same protected admission as a normal send.
const readMainQuestionBinding = Effect.fn("Orchestrator.readMainQuestionBinding")(function* (
  threadId: ThreadId,
  sourceRunId: RunId | null,
) {
  const sql = yield* Effect.serviceOption(SqlClient.SqlClient);
  if (Option.isNone(sql)) return undefined;
  const [schema] = yield* sql.value`
    SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'exodus_execution_bindings'
  `;
  if (schema === undefined) return undefined;
  const [binding] = yield* sql.value<{
    bindingId: BindingId;
    bindingGeneration: number;
    valid: 0 | 1;
  }>`
    SELECT binding.binding_id AS bindingId, binding.generation AS bindingGeneration,
      binding.status = 'valid' AND EXISTS (
        SELECT 1 FROM exodus_execution_snapshots AS source
        WHERE source.run_id = ${sourceRunId} AND source.thread_id = binding.thread_id
          AND source.binding_id = binding.binding_id AND source.binding_generation = binding.generation
      ) AS valid
    FROM exodus_execution_bindings AS binding
    WHERE binding.thread_id = ${threadId} AND binding.kind = 'bot_main'
    ORDER BY valid DESC, binding.generation DESC LIMIT 1
  `;
  return binding;
});

export function makeRuntimeRequestCommands(deps: RuntimeRequestCommandDeps) {
  const { projectionStore, idAllocator } = deps;

  const dispatchRuntimeRequestRespond = Effect.fn("Orchestrator.dispatchRuntimeRequestRespond")(
    function* (
      command: RuntimeResponse,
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
      const answeredBy = yield* enforceHumanOnlyWorkerActor(
        projectionStore, thread, requestNode?.runId, command, runtimeRequest,
      );
      if (workerQuestionEscalation in command) {
        return yield* recordWorkerQuestionEscalation(
          deps, command, thread.lineage.parentThreadId, runtimeRequest, requestNode?.runId,
          answeredBy, events,
        );
      }
      const humanWorkerAnswer = answeredBy?.kind === "user" &&
        workerResponseDispatchModel(command) !== undefined;
      if (yield* isIdenticalResolvedReplay(
        runtimeRequest, context.item, command, humanWorkerAnswer ? thread.id : undefined,
      ).pipe(mapDispatchError(command))) {
        return true as const;
      }
      if (
        runtimeRequest.status === "resolved" && runtimeRequest.kind === "user_input" &&
        runtimeRequest.answeredBy?.kind === "bot" && answeredBy?.kind === "user" &&
        command.decision === undefined && command.feedback === undefined &&
        workerResponseDispatchModel(command) !== undefined
      ) {
        if (normalizeAttachmentsRecord(command.attachmentsByQuestionId) !== undefined) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId, commandType: command.type,
            cause: "Attachments cannot be sent with a Worker answer override.",
          });
        }
        const decoded = yield* decodeUserInputAnswers(command.answers ?? {}).pipe(mapDispatchError(command));
        const normalized = normalizeDecodedUserInputAnswers(decoded);
        const replies = yield* formatRuntimeQuestionReplies(deps, command, thread, context.item, normalized);
        const questions = context.item?.type === "user_input_request" ? context.item.questions : [];
        const record = {
          requestId: runtimeRequest.id,
          answers: Object.fromEntries(
            questions.filter(({ id }) => Object.hasOwn(normalized, id))
              .map(({ id }) => [id, normalized[id]!]),
          ),
        };
        return yield* dispatchRuntimeResponseMessage(
          deps, command, replies, answeredBy, events, effects,
          { botId: runtimeRequest.answeredBy.botId, record },
        );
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
      const replies =
        runtimeRequest.responseCapability.type === "message" && resolvedNodeStatus !== "cancelled"
          ? yield* formatRuntimeQuestionReplies(deps, command, thread, approvalTurnItem, answers)
          : [];
      const mainQuestion =
        runtimeRequest.kind === "user_input" &&
        runtimeRequest.responseCapability.type === "message" &&
        resolvedNodeStatus === "completed" &&
        command.decision === undefined &&
        command.feedback === undefined
          ? yield* readMainQuestionBinding(command.threadId, requestNode?.runId ?? null).pipe(
              mapDispatchError(command),
            )
          : undefined;
      if (
        mainQuestion !== undefined &&
        (mainQuestion.valid !== 1 ||
          (yield* RuntimeRequestActor) !== "user" ||
          (yield* DispatchModeLimit) !== undefined ||
          command.answeredBy?.kind === "bot")
      ) {
        return yield* new OrchestratorDispatchError({
          commandId: command.commandId,
          commandType: command.type,
          cause: "The Main conversation can no longer receive this answer.",
        });
      }

      const emitEvent = emitCommandEvent(idAllocator, events, command);
      const now = yield* DateTime.now;
      const resolvedRequest = {
        ...runtimeRequest,
        status: "resolved" as const,
        resolvedAt: now,
        ...(command.decision === undefined ? {} : { decision: command.decision }),
        ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
        ...(answers === undefined ? {} : { answers }),
        ...(mainQuestion !== undefined
          ? { answeredBy: { kind: "user" as const } }
          : answeredBy === undefined
            ? {}
            : { answeredBy }),
      };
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
        if (mainQuestion !== undefined) {
          yield* Ref.update(effects, (existing) => [
            ...existing,
            {
              id: `exodus:main-question:continue:${command.threadId}:${command.requestId}`,
              commandId: command.commandId,
              threadId: command.threadId,
              request: {
                type: "exodus.main-question.continue",
                requestId: command.requestId,
                bindingId: mainQuestion.bindingId,
                bindingGeneration: mainQuestion.bindingGeneration,
                text: replies.join("\n\n"),
              },
            } satisfies PendingOrchestrationEffectV2,
          ]);
          return;
        }
        return yield* dispatchRuntimeResponseMessage(
          deps,
          command,
          replies,
          answeredBy,
          events,
          effects,
        );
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
