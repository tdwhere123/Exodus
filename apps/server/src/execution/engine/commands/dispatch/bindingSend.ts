import type { OrchestrationV2ServerCommand } from "@exodus/contracts/execution";
import type { ThreadId } from "@exodus/contracts/protocol/identity";
import type * as KeyedLock from "@exodus/shared/KeyedLock";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ServerSettingsService } from "../../../../host/settings/serverSettings.ts";
import { nativeDispatchCommandId } from "../../../../protocol/command/DispatchEffect.ts";
import { OrdinaryMainReturn, type BindingDelivery } from "../../../binding/DispatchEffect.ts";
import { DispatchExecutionSnapshot } from "../../../binding/executionSnapshots.ts";
import type { ThreadCommandExecutor } from "../../commit/ThreadCommandExecutor.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { mayStartSubagentFollowup } from "../router/dispatchPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../router/errors.ts";

export type SendMessage = Extract<OrchestrationV2ServerCommand, { type: "message.dispatch" }>;
export type OpenThread = Extract<OrchestrationV2ServerCommand, { type: "thread.create" }>;

export class BindingSend extends Context.Service<
  BindingSend,
  (delivery: BindingDelivery) => Effect.Effect<void, OrchestratorV2Error>
>()("@exodus/server/execution/engine/commands/dispatch/bindingSend") {}

// A binding owns one delivery id, also on the first turn. A durable envelope may
// still carry opening metadata if an earlier send won the race or after a restart.
export const makeBindingSend = (
  commit: (
    message: SendMessage,
    opening: OpenThread | null,
  ) => Effect.Effect<unknown, OrchestratorV2Error>,
): BindingSend["Service"] =>
  Effect.fn("BindingSend.deliver")(function* ({ id, threadId, request }: BindingDelivery) {
    const commandId = nativeDispatchCommandId(id);
    const { worker: _worker, ...message } = request.message;
    yield* commit(
      { ...message, commandId, threadId },
      request.create === null ? null : { ...request.create, commandId, threadId },
    ).pipe(
      Effect.provideService(DispatchExecutionSnapshot, request.snapshotId),
      Effect.provideService(OrdinaryMainReturn, request.ordinaryMainReturn === true),
    );
  });

type BindingCommitEffect = Effect.Effect<unknown, OrchestratorV2Error>;

// Binding deliveries preserve intake order before taking the parent and writer locks.
export function makeOwnedBindingSend(
  threadDispatch: Pick<ThreadCommandExecutor["Service"], "withLock">,
  messageIntake: KeyedLock.KeyedLock<ThreadId>,
  withSubagentParentLock: (
    threadId: ThreadId,
    dispatch: BindingCommitEffect,
  ) => BindingCommitEffect,
  commit: Parameters<typeof makeBindingSend>[0],
) {
  return makeBindingSend((message, opening) => {
    const dispatch = threadDispatch.withLock(message.threadId, commit(message, opening));
    return messageIntake.withLock(
      message.threadId,
      opening === null && mayStartSubagentFollowup(message)
        ? withSubagentParentLock(message.threadId, dispatch)
        : dispatch,
    );
  });
}

// Run under the writer lock, after receipt replay and snapshot selection.
export const prepareBindingOpen = Effect.fn("BindingSend.prepareOpen")(function* (
  store: Pick<ProjectionStoreV2["Service"], "findThread">,
  settings: Pick<ServerSettingsService["Service"], "getSettings">,
  command: SendMessage,
  opening: OpenThread | null,
) {
  const thread = yield* store.findThread(command.threadId).pipe(mapDispatchError(command));
  const target = thread ?? opening;
  const reject = (cause: string) =>
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause,
    });
  if (
    target === null ||
    (thread !== null &&
      (thread.deletedAt !== null ||
        (opening !== null && thread.lineage.relationshipToParent === "subagent") ||
        (opening !== null &&
          (thread.projectId !== opening.projectId ||
            thread.worktreePath !== opening.worktreePath))))
  )
    return yield* reject("The binding no longer matches its execution thread.");
  const instance = (command.modelSelection ?? target.modelSelection).instanceId;
  if (
    !resolveProjectProviderInstanceEnabled(
      yield* settings.getSettings.pipe(Effect.orDie),
      target.projectId,
      instance,
    )
  )
    return yield* reject("The provider for this project is disabled.");
  return thread === null ? opening : null;
});
