import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2RuntimeRequest,
  RuntimeRequestAnswerActor,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";

import {
  hasEphemeralWorkerExecutionBinding,
  isNonWakingWorkerSubagent,
  isWorkerQuestionOrigin,
  RuntimeRequestActor,
  RuntimeRequestBotActor,
  workerQuestionEscalation,
  workerResponseDispatchModel,
} from "../../../binding/executionDispatch.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  mapProjectionError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

type RuntimeResponse = Extract<OrchestrationV2Command, { type: "runtime-request.respond" }>;

export const resolveRuntimeResponseActor = Effect.fn("Orchestrator.resolveRuntimeResponseActor")(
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
    // Normal live approvals have no Worker actor policy. Record an explicit UI attribution
    // only when the trusted caller is human; implicit cleanup and agent calls stay unattributed.
    if (
      !worker &&
      (request.kind === "user_input" ||
        request.responseCapability.type !== "live" ||
        command.answeredBy?.kind !== "user")
    )
      return;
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
    if (!worker) return;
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
      cause:
        request.kind === "user_input"
          ? "Only a human user or the dispatching Bot can answer this Worker question."
          : "Only a human user can answer runtime requests for a worker thread.",
    });
  },
);
