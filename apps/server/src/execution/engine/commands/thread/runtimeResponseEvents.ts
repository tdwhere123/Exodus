import type {
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2InternalCommand,
  OrchestrationV2RuntimeRequest,
  RuntimeRequestAnswerActor,
} from "@exodus/contracts/execution";
import { MessageId, TurnItemId } from "@exodus/contracts/protocol/identity";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as Ref from "effect/Ref";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent, nextTurnItemOrdinalForProjection } from "../router/context.ts";
import { mapDispatchError, mapProjectionError } from "../../../kernel/commandErrors.ts";

type RuntimeResponse = Extract<
  OrchestrationV2Command,
  { readonly type: "runtime-request.respond" }
>;
interface RuntimeResponseEventDeps {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly projectionStore: ProjectionStoreV2["Service"];
}

const RUNTIME_REQUEST_DELIVERY_FAILED_MESSAGE =
  "Exodus could not confirm that your answer reached the agent. If the run stays stuck, stop it and try again.";

type RuntimeResponseContext = Effect.Success<
  ReturnType<ProjectionStoreV2["Service"]["getRuntimeResponseContext"]>
>;

const appendApprovalFeedback = Effect.fnUntraced(function* ({
  command,
  runtimeRequest,
  context,
  emitEvent,
  idAllocator,
  projectionStore,
  now,
  feedback,
}: RuntimeResponseEventDeps & {
  readonly command: RuntimeResponse;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly context: RuntimeResponseContext;
  readonly emitEvent: ReturnType<typeof emitCommandEvent>;
  readonly now: DateTime.Utc;
  readonly feedback: string;
}) {
  const requestNode = context.node;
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
      text: feedback,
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
      providerThreadId: context.item?.providerThreadId ?? requestNode?.providerThreadId ?? null,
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
      text: feedback,
      attachments: [],
      createdBy: "user",
      creationSource: "server",
    },
  });
});

/** Append pending command events in feedback, request, node, then item order. The caller commits. */
export const appendRuntimeResponseEvents = Effect.fnUntraced(function* ({
  command,
  runtimeRequest,
  context,
  events,
  idAllocator,
  projectionStore,
  now,
  resolvedNodeStatus,
  answers,
  answeredBy,
}: RuntimeResponseEventDeps & {
  readonly command: RuntimeResponse;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly context: RuntimeResponseContext;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly now: DateTime.Utc;
  readonly resolvedNodeStatus: "cancelled" | "completed";
  readonly answers: RuntimeResponse["answers"];
  readonly answeredBy: RuntimeRequestAnswerActor | undefined;
}) {
  const { node: requestNode, item: approvalTurnItem, session: providerSession } = context;
  const emitEvent = emitCommandEvent(idAllocator, events, command);
  const resolvedRequest = {
    ...runtimeRequest,
    status: "resolved" as const,
    resolvedAt: now,
    ...(command.decision === undefined ? {} : { decision: command.decision }),
    ...(command.feedback === undefined ? {} : { feedback: command.feedback }),
    ...(answers === undefined ? {} : { answers }),
    ...(answeredBy === undefined ? {} : { answeredBy }),
  };
  if (command.feedback !== undefined) {
    yield* appendApprovalFeedback({
      command,
      runtimeRequest,
      context,
      emitEvent,
      idAllocator,
      projectionStore,
      now,
      feedback: command.feedback,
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
                  approvalTurnItem.questions.map((question) => [question.id, question.question]),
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
});

/**
 * Respond resolves the request before delivery, and a failed delivery cannot
 * tell whether the provider is still waiting, so the answer stays recorded and
 * the timeline shows the failure instead of a run spinning with no question.
 */
export const makeRuntimeResponseDeliveryFailure = ({
  projectionStore,
  idAllocator,
}: RuntimeResponseEventDeps) =>
  Effect.fn("Orchestrator.dispatchRuntimeRequestDeliveryFail")(function* (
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
