import {
  CommandId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2Subagent,
} from "@exodus/contracts/execution";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { reportLabel } from "@exodus/provider-core/server/notification";
import * as KeyedLock from "@exodus/shared/KeyedLock";

import { isSystemWakeDisposed, questionWakeMessageId } from "../../binding/systemWakeSnapshot.ts";
import { isWorkerDelegationId } from "../../binding/workerCausality.ts";
import {
  isProductWorkerThread,
  readWorkerQuestionTargets,
  readWorkerQuestions,
  type WorkerQuestionTarget,
} from "../../binding/continuation/workerQuestionRouting.ts";
import { forkParked } from "../../../platform/lifecycle/serverActivation.ts";
import * as Orchestrator from "../commands/router/Orchestrator.ts";
import { EventSinkV2, liveDomainEvents } from "../commit/EventSink.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";

export class DelegatedTaskQuestionReactor extends Context.Service<
  DelegatedTaskQuestionReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("@exodus/server/execution/engine/reactions/DelegatedTaskQuestionReactor") {}

const isPendingLiveQuestion = (request: OrchestrationV2RuntimeRequest) =>
  request.kind === "user_input" &&
  request.status === "pending" &&
  request.responseCapability.type === "live";

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;

  const wakeParent = Effect.fnUntraced(function* (
    task: Pick<OrchestrationV2Subagent, "id" | "threadId" | "childThreadId" | "title" | "prompt">,
    request: OrchestrationV2RuntimeRequest,
  ) {
    if (task.childThreadId === null || request.escalatedToUserAt != null) {
      return;
    }
    const key = `${task.threadId}:${request.id}`;
    const label = reportLabel(task.title?.trim() || task.prompt);
    const situation =
      request.responseCapability.type === "message"
        ? `Delegated task ${task.id} asked a question and is still working.`
        : `Delegated task ${task.id} is blocked on a question and cannot continue until it is answered.`;
    const guidance = isWorkerDelegationId(task.id)
      ? "Use action respond if the answer follows from the task or the user's instructions. Your answer is recorded under your Bot identity and grants no approval. If you cannot answer, use action escalate with a concise reason to hand the question to the user."
      : "Answer it with action respond when the answer follows from the task or the user's instructions; otherwise ask the user, then answer it.";
    yield* engine
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:delegated-task-question:${key}`),
        threadId: task.threadId,
        messageId: questionWakeMessageId(task.threadId, request.id),
        text: `${situation} Read it with exodus_pending_request action read, threadId ${task.childThreadId}, and requestId ${request.id}. ${guidance}`,
        notification: {
          source: { kind: "delegated_task", taskIds: [task.id], childThreadId: task.childThreadId },
          outcome: "updated",
          summary: `Delegated task${label === undefined ? "" : ` "${label}"`} has a question`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.catchIf(
          (error) =>
            error._tag === "OrchestratorDispatchError" && isSystemWakeDisposed(error.cause),
          () => Effect.void,
        ),
      );
  });

  const cancelQueuedWakes = Effect.fnUntraced(function* (
    parentThreadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    for (const requestId of requestIds) {
      const key = `${parentThreadId}:${requestId}`;
      const messageId = questionWakeMessageId(parentThreadId, requestId);
      const [queued] = yield* sql<{ id: RunId; queueRevision: number | null }>`
        SELECT run_id AS id, json_extract(payload_json, '$.queueRevision') AS queueRevision
        FROM exodus_runs WHERE thread_id = ${parentThreadId} AND status = 'queued'
          AND json_extract(payload_json, '$.userMessageId') = ${messageId}
      `;
      if (queued === undefined) continue;
      yield* engine
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:delegated-task-question-cancel:${key}`),
          threadId: parentThreadId,
          runId: queued.id,
          expectedRevision: queued.queueRevision ?? 0,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("cancelling a delegated task question wake failed", {
              threadId: parentThreadId,
              requestId,
              cause,
            }),
          ),
        );
    }
  });

  const findChildQuestionTask = (
    subagents: ReadonlyArray<OrchestrationV2Subagent>,
    taskId: OrchestrationV2Subagent["id"] | undefined,
  ) => subagents.find((candidate) => candidate.origin === "app_owned" && candidate.id === taskId);

  const reactToWorkerQuestions = Effect.fn("DelegatedTaskQuestionReactor.workerQuestions")(
    function* (target: WorkerQuestionTarget, requestId?: RuntimeRequestId) {
      for (const { request, runStatus } of yield* readWorkerQuestions(sql, target)) {
        if (requestId !== undefined && request.id !== requestId) continue;
        if (
          target.active !== 1 ||
          request.status !== "pending" ||
          request.escalatedToUserAt != null ||
          ["completed", "cancelled", "interrupted", "failed"].includes(runStatus)
        ) {
          yield* cancelQueuedWakes(target.threadId, [request.id]);
          continue;
        }
        // A live blocking wait delivers its own question until the frozen parent Run settles.
        if (
          request.responseCapability.type === "live" &&
          ["preparing", "starting", "running"].includes(target.parentStatus)
        )
          continue;
        yield* wakeParent(target, request);
      }
    },
  );

  const onTaskUpdate = Effect.fn("DelegatedTaskQuestionReactor.onTaskUpdate")(function* (
    task: OrchestrationV2Subagent,
  ) {
    if (isWorkerDelegationId(task.id)) {
      if (task.childThreadId !== null) {
        for (const target of yield* readWorkerQuestionTargets(sql, task.childThreadId)) {
          if (target.id === task.id) yield* reactToWorkerQuestions(target);
        }
      }
      return;
    }
    if (
      task.origin !== "app_owned" ||
      task.completionWake === "never" ||
      task.childThreadId === null ||
      !["completed", "failed", "cancelled", "interrupted"].includes(task.status)
    ) {
      return;
    }
    // A settled task can no longer use an answer to its still-pending questions.
    const { runtimeRequests } = yield* projections.getThreadRecords(task.childThreadId, [
      "runtimeRequests",
    ]);
    const questions = runtimeRequests.filter((request) => request.kind === "user_input");
    if (questions.length === 0) return;
    const child = yield* projections.getThreadRecords(task.childThreadId, ["runs", "nodes"]);
    const taskRunIds = new Set(
      child.runs
        .filter(
          (run) =>
            run.delegatedTaskId === task.id ||
            (run.delegatedTaskId === undefined &&
              child.thread.forkedFrom?.type === "node" &&
              child.thread.forkedFrom.nodeId === task.id),
        )
        .map((run) => run.id),
    );
    const taskNodeIds = new Set(
      child.nodes
        .filter((node) => node.runId !== null && taskRunIds.has(node.runId))
        .map((node) => node.id),
    );
    yield* cancelQueuedWakes(
      task.threadId,
      questions.filter((request) => taskNodeIds.has(request.nodeId)).map((request) => request.id),
    );
  });

  // Runs for every domain event; most events return before any work is needed.
  const handle: DelegatedTaskQuestionReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "run.updated") {
        if (
          !["completed", "failed", "waiting", "cancelled", "interrupted"].includes(
            event.payload.status,
          )
        )
          return;
        for (const target of yield* readWorkerQuestionTargets(
          sql,
          event.threadId,
          event.payload.id,
        )) {
          yield* reactToWorkerQuestions(target);
        }
        if (yield* isProductWorkerThread(sql, event.threadId)) return;
        if (!["completed", "failed", "waiting"].includes(event.payload.status)) return;
        const parent = yield* projections.getThreadRecords(event.threadId, ["subagents"]);
        if (parent.thread.archivedAt !== null || parent.thread.deletedAt !== null) return;
        for (const task of parent.subagents) {
          if (
            task.origin !== "app_owned" ||
            isWorkerDelegationId(task.id) ||
            task.runId !== event.payload.id ||
            task.completionWake !== "settled_only" ||
            task.completionDelivery?.state === "disposed" ||
            task.childThreadId === null ||
            ["completed", "failed", "cancelled", "interrupted"].includes(task.status)
          ) {
            continue;
          }
          const child = yield* projections.getThreadRecords(task.childThreadId, [
            "runtimeRequests",
          ]);
          for (const request of child.runtimeRequests) {
            if (!isPendingLiveQuestion(request)) continue;
            yield* wakeParent(task, request).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("catching up a delegated task question failed", {
                  taskId: task.id,
                  requestId: request.id,
                  cause,
                }),
              ),
            );
          }
        }
        return;
      }
      if (event.type === "subagent.updated") return yield* onTaskUpdate(event.payload);
      if (event.type !== "runtime-request.updated" || event.payload.kind !== "user_input") {
        return;
      }
      if (yield* isProductWorkerThread(sql, event.threadId)) {
        for (const target of yield* readWorkerQuestionTargets(sql, event.threadId)) {
          yield* reactToWorkerQuestions(target, event.payload.id);
        }
        return;
      }
      const child = yield* projections.getThread(event.threadId);
      const parentThreadId = child.lineage.parentThreadId;
      if (parentThreadId === null) return;
      const request = yield* projections.getRuntimeRequest(event.threadId, event.payload.id);
      if (
        event.payload.status !== "pending" ||
        request?.status !== "pending" ||
        request.escalatedToUserAt != null
      ) {
        yield* cancelQueuedWakes(parentThreadId, [event.payload.id]);
        return;
      }
      const parent = yield* projections.getThreadRecords(parentThreadId, ["subagents", "runs"]);
      const { runs } = yield* projections.getThreadRecords(child.id, ["runs"]);
      const run =
        runs.find((candidate) => candidate.id === event.runId) ??
        runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];
      const taskId =
        run?.delegatedTaskId ??
        (child.forkedFrom?.type === "node" ? child.forkedFrom.nodeId : undefined);
      const task = findChildQuestionTask(parent.subagents, taskId);
      if (
        task === undefined ||
        isWorkerDelegationId(task.id) ||
        task.completionWake === "never" ||
        parent.thread.archivedAt !== null ||
        parent.thread.deletedAt !== null
      ) {
        return;
      }
      // A blocking delegate_task wait delivers the question itself.
      if (
        task.completionWake === "settled_only" &&
        event.payload.responseCapability.type === "live" &&
        parent.runs.some(
          (run) =>
            run.id === task.runId &&
            (run.status === "preparing" || run.status === "starting" || run.status === "running"),
        )
      ) {
        return;
      }
      yield* wakeParent(task, request);
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking the parent of a delegated task question failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  // Every wake and cancel goes to the parent, so keying by it keeps a question's wake ahead of
  // its task's cancel while a busy parent's lock delays only that parent's reactions.
  const parentOf = Effect.fn("DelegatedTaskQuestionReactor.parentOf")(function* (
    event: OrchestrationV2DomainEvent,
  ) {
    switch (event.type) {
      case "run.updated":
        return (
          (yield* readWorkerQuestionTargets(sql, event.threadId))[0]?.threadId ?? event.threadId
        );
      case "subagent.updated":
        return event.payload.threadId;
      case "runtime-request.updated":
        if (event.payload.kind !== "user_input") return null;
        if (yield* isProductWorkerThread(sql, event.threadId)) {
          return (yield* readWorkerQuestionTargets(sql, event.threadId))[0]?.threadId ?? null;
        }
        return (yield* projections.getThread(event.threadId)).lineage.parentThreadId;
      default:
        return null;
    }
  });

  const start: DelegatedTaskQuestionReactor["Service"]["start"] = Effect.fn(
    "DelegatedTaskQuestionReactor.start",
  )(function* () {
    const parentReactions = yield* KeyedLock.makeRunner<ThreadId>();
    yield* forkParked(
      Stream.runForEach(liveDomainEvents(eventSink), (event) =>
        parentOf(event).pipe(
          Effect.flatMap((parentThreadId) =>
            parentThreadId === null
              ? Effect.void
              : parentReactions.run(parentThreadId, handle(event)),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("finding the parent of a delegated task question failed", {
              threadId: event.threadId,
              cause,
            }),
          ),
        ),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated task question event stream failed", { cause }),
        ),
      ),
    );
  });

  return { start, handle } satisfies DelegatedTaskQuestionReactor["Service"];
});

export const layer = Layer.effect(DelegatedTaskQuestionReactor, make);
