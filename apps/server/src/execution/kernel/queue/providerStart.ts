import type {
  ModelSelection,
  OrchestrationV2ProviderSession,
  OrchestrationV2ProviderThread,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import type { CommandId, ProviderSessionId } from "@exodus/contracts/protocol/identity";
import { modelSelectionsEqual } from "@exodus/shared/model";
import * as Effect from "effect/Effect";
import { mapDispatchError, OrchestratorDispatchError } from "../commandErrors.ts";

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
