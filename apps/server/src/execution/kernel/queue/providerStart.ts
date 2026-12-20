import type { IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";
import type * as DateTime from "effect/DateTime";
import type { ExecutionPolicyShape } from "../../binding/executionStart.ts";
import { pendingProviderThread } from "../../provider/providerThread.ts";
import type {
  ModelSelection,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type {
  CommandId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { modelSelectionsEqual } from "@exodus/shared/model";
import * as Effect from "effect/Effect";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  OrchestratorProviderAdapterError,
} from "../commandErrors.ts";

interface ProviderStartPlan {
  readonly instanceChanged: boolean;
  readonly releaseProviderSessionIds: ReadonlyArray<ProviderSessionId>;
  readonly transition: { readonly type: string };
}

// Adapters classify native continuity; the kernel alone decides whether a start
// may release those sessions, must wait, or must refuse an interactive send.
export function makeProviderStart<S extends ProviderStartPlan, E>(ports: {
  readonly plan: (input: {
    readonly projection: OrchestrationV2ThreadProjection;
    readonly targetModelSelection: ModelSelection;
  }) => Effect.Effect<S, E>;
  readonly sessionHasBackgroundWork: (
    session: OrchestrationV2ProviderSession,
    threads: OrchestrationV2ThreadProjection["providerThreads"],
  ) => Effect.Effect<boolean>;
}) {
  return Effect.fn("ExecutionKernel.planProviderStart")(function* (input: {
    readonly commandId: CommandId;
    readonly projection: OrchestrationV2ThreadProjection;
    readonly modelSelection: ModelSelection;
    readonly activeProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly freshContext: boolean;
    readonly delivery: "direct" | "queued";
    readonly followsCurrent: boolean;
    readonly scheduled: boolean;
  }) {
    const { projection, modelSelection, activeProviderThread, freshContext } = input;
    const selectionChanged = !modelSelectionsEqual(
      projection.thread.modelSelection,
      modelSelection,
    );
    const isProviderSwitch =
      activeProviderThread !== undefined &&
      activeProviderThread.providerInstanceId !== modelSelection.instanceId;
    const switchFromActive = isProviderSwitch && input.followsCurrent;
    const switchPlan =
      switchFromActive || (input.delivery === "queued" && selectionChanged)
        ? yield* ports
            .plan({
              projection: switchFromActive
                ? {
                    ...projection,
                    thread: {
                      ...projection.thread,
                      modelSelection: {
                        ...projection.thread.modelSelection,
                        instanceId: activeProviderThread.providerInstanceId,
                      },
                    },
                  }
                : projection,
              targetModelSelection: modelSelection,
            })
            .pipe(mapDispatchError({ commandId: input.commandId, type: "message.dispatch" }))
        : null;
    const releasable = projection.providerSessions.filter(
      (session) =>
        session.status !== "stopped" &&
        session.status !== "error" &&
        (switchPlan?.releaseProviderSessionIds.includes(session.id) ||
          (freshContext && session.id === activeProviderThread?.providerSessionId)),
    );
    const sessionsToDetach: Array<OrchestrationV2ProviderSession> = [];
    let blocked = false;
    for (const session of releasable) {
      if (!(yield* ports.sessionHasBackgroundWork(session, projection.providerThreads))) {
        sessionsToDetach.push(session);
        continue;
      }
      if (input.delivery === "direct" && !(freshContext && input.scheduled)) {
        return yield* new OrchestratorDispatchError({
          commandId: input.commandId,
          commandType: "message.dispatch",
          cause: freshContext
            ? "The current session is still running background agents or commands, and a fresh session would end them. Wait for them to finish, or press Stop, then send the message again."
            : "The previous provider is still running background agents or commands, and switching would end them. Wait for them to finish, or press Stop, then send the message again.",
        });
      }
      // Unattended handoffs/fresh starts leave busy sessions alive. Native
      // resume must wait so two sessions cannot own the same native history.
      if (!freshContext && switchPlan?.transition.type === "restart_and_resume") blocked = true;
    }
    return {
      switchPlan,
      selectionChanged,
      isProviderSwitch,
      sessionsToDetach,
      blocked,
      canResumeAcrossInstances:
        !freshContext &&
        (input.delivery === "queued" ? switchPlan?.instanceChanged === true : isProviderSwitch) &&
        activeProviderThread?.nativeThreadRef != null &&
        switchPlan?.transition.type === "restart_and_resume",
    };
  });
}

// A native thread may cross accounts. A live session belongs to one instance
// and cannot be claimed by the run scheduled to detach it.
export const reserveProviderSession = Effect.fn("ExecutionKernel.reserveProviderSession")(
  function* (
    allocator: IdAllocatorV2["Service"],
    input: {
      readonly threadId: ThreadId;
      readonly providerInstanceId: ProviderInstanceId;
      readonly target: OrchestrationV2ProviderThread | undefined;
      readonly releasing?: ReadonlyArray<ProviderSessionId> | undefined;
    },
  ) {
    const { threadId, providerInstanceId, target, releasing } = input;
    if (
      target?.providerSessionId != null &&
      target.providerInstanceId === providerInstanceId &&
      !releasing?.includes(target.providerSessionId)
    )
      return target.providerSessionId;
    return yield* allocator.allocate.providerSession({ providerInstanceId, threadId });
  },
);

export const prepareDispatchSession = Effect.fn("ExecutionKernel.prepareDispatchSession")(
  function* <Adapter extends { readonly driver: OrchestrationV2ProviderThread["driver"] }, E>(
    ports: {
      readonly idAllocator: IdAllocatorV2["Service"];
      readonly providerAdapters: {
        readonly get: (instanceId: ProviderInstanceId) => Effect.Effect<Adapter, E>;
      };
      readonly runtimePolicy: ExecutionPolicyShape;
    },
    input: {
      readonly command: {
        readonly commandId: CommandId;
        readonly threadId: ThreadId;
        readonly type: "message.dispatch";
      };
      readonly projection: Pick<OrchestrationV2ThreadProjection, "thread" | "providerSessions">;
      readonly modelSelection: ModelSelection;
      readonly now: DateTime.Utc;
      readonly ordinal: number;
      readonly runId: RunId;
      readonly target: OrchestrationV2ProviderThread | undefined;
      readonly mode: "deferred" | "direct" | "handoff";
    },
  ) {
    const { command, projection, modelSelection, target, now, ordinal, runId, mode } = input;
    const providerInstanceId = modelSelection.instanceId;
    const threadId = command.threadId;
    const adapterError = Effect.mapError(
      (cause: unknown) =>
        new OrchestratorProviderAdapterError({
          commandId: command.commandId,
          providerInstanceId,
          cause,
        }),
    );
    const adapter = yield* ports.providerAdapters.get(providerInstanceId).pipe(adapterError);
    const providerSessionId = yield* reserveProviderSession(ports.idAllocator, {
      threadId,
      providerInstanceId,
      target,
    }).pipe(mapDispatchError(command));
    const providerThread =
      target === undefined
        ? pendingProviderThread(ports.idAllocator, {
            driver: adapter.driver,
            providerInstanceId,
            providerSessionId,
            threadId,
            runId,
            ordinal,
            now,
          })
        : {
            ...target,
            providerInstanceId,
            providerSessionId,
            lastRunOrdinal: ordinal,
            updatedAt: now,
          };
    // A deferred launch may still be preparing its checkout. Resolve the
    // workspace and create the checkpoint only at prepared-run.release.
    const checkpointCwd =
      mode === "deferred"
        ? null
        : ((yield* ports.runtimePolicy
            .resolve({ thread: projection.thread, modelSelection })
            .pipe(mapDispatchError(command))).cwd ??
          (mode === "handoff"
            ? projection.providerSessions.find((session) => session.id === providerSessionId)?.cwd
            : undefined) ??
          projection.thread.worktreePath ??
          process.cwd());
    return { providerThread, providerSessionId, adapter, adapterError, checkpointCwd };
  },
);
