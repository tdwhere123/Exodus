import type { makeQueuedRunStart } from "../queue/queuedRunStart.ts";
import type { makeDelegatedDeliveryOffers } from "../delegation/delegationRequests.ts";
import {
  DispatchTargetProject,
  DispatchModeLimit,
  commandThreadId,
  refuseAboveDispatchModeLimit,
} from "../../kernel/commandScope.ts";
import { prepareBindingOpen } from "../dispatch/bindingSend.ts";
import { mapProjectionError, OrchestratorDispatchError } from "../../kernel/commandErrors.ts";
import type { WriteOwner } from "../../kernel/writeAuthority.ts";
import type { CommandJournal } from "../../kernel/commandJournal.ts";
import { executeCommand } from "../../kernel/commandWrite.ts";
import { makeAcceptedQueueStart } from "../../kernel/queueProof.ts";
import type { ExecutionServerCommand } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as SourceAuthorization from "../../../access/disclosure/SourceAuthorization.ts";
import {
  prepareExecutionDispatch,
  provideDispatchContext,
} from "../../binding/executionDispatch.ts";
import { OrdinaryMainReturn } from "../../binding/DispatchEffect.ts";
import type { OpenThread } from "../dispatch/bindingSend.ts";
import {
  IdleCompactionSink,
  makeCompactOnReturn,
} from "../../sessions/IdleCompactionMaintenance.ts";
import { withCommandMetrics } from "../../../platform/observability/Metrics.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import { UnifiedCommandReceiptStore } from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { EventSinkV2 } from "../../commit/EventSink.ts";
import { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import type { ThreadWritePlan } from "./threadWritePorts.ts";
import {
  makeWritePlanner,
  commandSpanAttributes,
  type CommandDispatchPlan,
} from "../../kernel/commandPlan.ts";
import type { OrchestratorV2DispatchResult } from "../../kernel/writeAuthority.ts";
import { mapDispatchError, type OrchestratorV2Error } from "../../kernel/commandErrors.ts";

const checkDispatchProject = Effect.fn("Execution.checkDispatchProject")(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThread">,
  command: ExecutionServerCommand,
) {
  if (command.type !== "message.dispatch") return;
  const targetProject = yield* DispatchTargetProject;
  if (targetProject === undefined) return;
  const thread = yield* projectionStore.getThread(command.threadId).pipe(mapDispatchError(command));
  if (targetProject !== thread.projectId) {
    return yield* new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause: "The destination thread belongs to a different project.",
    });
  }
});

const prepareTarget = Effect.fn("Execution.prepareTarget")(function* (
  projectionStore: Pick<ProjectionStoreV2["Service"], "getThreadShell" | "findThread">,
  settings: ServerSettings.ServerSettingsService["Service"],
  command: ExecutionServerCommand,
  bindingOpen?: OpenThread | null,
) {
  const opening = yield* prepareBindingOpen(projectionStore, settings, command, bindingOpen);
  // Recheck under the lock because the user may have raised modes since sender preflight.
  if ((yield* DispatchModeLimit) === undefined) return opening;
  const threadId = commandThreadId(command);
  const modes =
    opening ?? (yield* projectionStore.getThreadShell(threadId).pipe(mapProjectionError(threadId)));
  if (modes !== null) yield* refuseAboveDispatchModeLimit(command, threadId, modes);
  return opening;
});

type QueueCommit = ReturnType<typeof makeQueuedRunStart>["queue"];
type OfferCommit = Pick<
  ReturnType<typeof makeDelegatedDeliveryOffers>,
  "offerDelegatedCompletionDeliveries"
>;
type WritePlan = ReturnType<typeof makeWritePlanner>;
export const makeCommandCommit = Effect.fn("Execution.commandCommit")(function* (
  queue: QueueCommit,
  offers: OfferCommit,
  plan: WritePlan,
) {
  const executionSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const sourceAuthorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const eventSink = yield* EventSinkV2;
  const commandReceipts = yield* UnifiedCommandReceiptStore;
  const projectionStore = yield* ProjectionStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerSessions = yield* ProviderSessionManagerV2;
  const compactionSink = Option.getOrUndefined(yield* Effect.serviceOption(IdleCompactionSink));
  const compactOnReturn = makeCompactOnReturn(
    serverSettings,
    projectionStore,
    providerSessions,
    compactionSink?.persistCompleted,
  );
  const startAcceptedQueue = makeAcceptedQueueStart({ projectionStore, queue });
  return Effect.fn("execution.dispatch.withReceipt")(function* (
    command: ExecutionServerCommand,
    source: WriteOwner | ThreadWritePlan,
    bindingOpen?: OpenThread | null,
  ): Effect.fn.Return<OrchestratorV2DispatchResult, OrchestratorV2Error> {
    yield* Effect.annotateCurrentSpan(commandSpanAttributes(command));
    yield* checkDispatchProject(projectionStore, command);
    return yield* executeCommand({
      owner: typeof source === "string" ? source : source.owner,
      command,
      journal: eventSink,
      receipts: commandReceipts,
      startAcceptedQueue,
      catchUpBeforeSend: (threadId) =>
        queue.catchUpBeforeSend(threadId).pipe(mapDispatchError(command)),
      offerDeliveries: (threadId) =>
        offers.offerDelegatedCompletionDeliveries(threadId).pipe(mapDispatchError(command)),
      advanceAfterSteer: (threadId) =>
        queue.advanceAfterSteer(threadId).pipe(mapDispatchError(command)),
      prepare: Effect.gen(function* () {
        const execution = yield* prepareExecutionDispatch(
          command,
          Option.getOrUndefined(executionSql),
          sourceAuthorization,
        ).pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, serverSettings),
          mapDispatchError(command),
        );
        command = execution.command;
        const opening = yield* prepareTarget(projectionStore, serverSettings, command, bindingOpen);
        return {
          command,
          opening: opening !== null,
          snapshotId: execution.snapshotId,
          ...("protectedSteer" in execution ? { protectedSteer: execution.protectedSteer } : {}),
          plan: (typeof source === "string" ? plan(command, opening, source) : source.plan).pipe(
            provideDispatchContext(command, executionSql, execution.snapshotId),
          ),
          beforeCommit: Effect.fn("Execution.compactBeforeCommit")(function* (
            attachment: Parameters<CommandJournal["commitCommand"]>[0]["execution"],
            plan: CommandDispatchPlan,
          ) {
            if (
              command.type === "message.dispatch" &&
              command.dispatchMode.type === "start_immediately" &&
              attachment !== undefined &&
              Option.isSome(executionSql) &&
              (yield* OrdinaryMainReturn)
            ) {
              const draft = plan.events.find(
                (event) => event.type === "run.created" && event.runId === attachment.runId,
              );
              if (draft?.type === "run.created") {
                yield* compactOnReturn(attachment.snapshotId, draft.payload).pipe(
                  Effect.provideService(SqlClient.SqlClient, executionSql.value),
                );
              }
            }
          }),
        };
      }),
    });
  }, withCommandMetrics);
});
