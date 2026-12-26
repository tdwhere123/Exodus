import {
  BindingExecution,
  OriginNoticeAdmission,
  WorkOriginNoticeWrites,
  makeBindingExecution,
  makeWorkOriginNoticeWrites,
} from "../../kernel/BindingExecution.ts";
import { isProjectionStoreThreadNotFoundError } from "../../projection/errors.ts";
import { StrictNativeForkRequested } from "../thread/contextTransferState.ts";
import type { ExecutionServerCommand } from "@exodus/contracts/execution";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { ServerSettingsService } from "../../../host/settings/serverSettings.ts";
import { nativeDispatchCommandId } from "../../../protocol/command/DispatchEffect.ts";
import { OrdinaryMainReturn, type BindingDelivery } from "../../binding/DispatchEffect.ts";
import { DispatchExecutionSnapshot } from "../../binding/executionSnapshots.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";

type SendMessage = Extract<ExecutionServerCommand, { type: "message.dispatch" }>;
export type OpenThread = Extract<ExecutionServerCommand, { type: "thread.create" }>;

export class BindingSend extends Context.Service<
  BindingSend,
  (delivery: BindingDelivery) => Effect.Effect<void, OrchestratorV2Error>
>()("@exodus/server/execution/commands/dispatch/bindingSend") {}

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

// Run under the writer lock, after receipt replay and snapshot selection.
export const prepareBindingOpen = Effect.fn("BindingSend.prepareOpen")(function* (
  store: Pick<ProjectionStoreV2["Service"], "findThread">,
  settings: Pick<ServerSettingsService["Service"], "getSettings">,
  command: ExecutionServerCommand,
  opening: OpenThread | null | undefined,
) {
  const reject = (cause: string) =>
    new OrchestratorDispatchError({
      commandId: command.commandId,
      commandType: command.type,
      cause,
    });
  if (command.type === "delegated_task.request" && "projectId" in command) {
    if (
      !resolveProjectProviderInstanceEnabled(
        yield* settings.getSettings.pipe(Effect.orDie),
        command.projectId,
        command.modelSelection.instanceId,
      )
    )
      return yield* reject("The provider for this project is disabled.");
    return null;
  }
  if (command.type !== "message.dispatch" || opening === undefined) return null;
  const thread = yield* store.findThread(command.threadId).pipe(mapDispatchError(command));
  const target = thread ?? opening;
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

// One locked writer handles control, segment and fork receipts. Origin notices
// use the binding intake path with no permission to open a missing thread.
export function bindingPorts(
  projectionStore: ProjectionStoreV2["Service"],
  controls: {
    readonly sendMessage: Parameters<typeof makeBindingSend>[0];
    readonly dispatch: (
      command:
        | Parameters<BindingExecution["Service"]["dispatchBindingControl"]>[0]
        | Parameters<BindingExecution["Service"]["stopExecution"]>[0]
        | Extract<ExecutionServerCommand, { type: "thread.fork" | "thread.create" }>,
    ) => Effect.Effect<unknown, OrchestratorV2Error>;
    readonly requestDelegatedTask: (
      ...input: Parameters<BindingExecution["Service"]["delegateWorker"]>
    ) => Effect.Effect<unknown, OrchestratorV2Error>;
  },
  reconcileWorkerCompletion: BindingExecution["Service"]["reconcileWorkerCompletion"],
) {
  const { dispatch: dispatchWithReceipt, requestDelegatedTask, sendMessage } = controls;
  const send = makeBindingSend(sendMessage);
  const bindingWrite = (write: Effect.Effect<unknown, OrchestratorV2Error>) =>
    write.pipe(
      Effect.asVoid,
      Effect.mapError((error) => ({
        _tag: "BindingCommandFailed" as const,
        cause: "cause" in error && typeof error.cause === "string" ? error.cause : error.message,
      })),
    );
  const bindings = makeBindingExecution(
    (threadId) =>
      projectionStore.getThreadRecords(threadId, ["runs", "attempts"]).pipe(
        Effect.mapError((error) => ({
          _tag: isProjectionStoreThreadNotFoundError(error)
            ? ("BindingMissing" as const)
            : ("BindingReadFailed" as const),
        })),
      ),
    (command) => bindingWrite(dispatchWithReceipt(command)),
    (command) =>
      bindingWrite(
        dispatchWithReceipt(command).pipe(Effect.provideService(StrictNativeForkRequested, true)),
      ),
    (command) => bindingWrite(dispatchWithReceipt(command)),
    (command, snapshotId) => requestDelegatedTask(command, snapshotId).pipe(Effect.asVoid),
    reconcileWorkerCompletion,
  );
  return Context.make(BindingSend, send).pipe(
    Context.add(BindingExecution, bindings),
    Context.add(
      WorkOriginNoticeWrites,
      makeWorkOriginNoticeWrites((message, admit) =>
        bindingWrite(
          sendMessage(message, null).pipe(
            Effect.provideService(
              OriginNoticeAdmission,
              admit === undefined
                ? undefined
                : {
                    threadId: message.threadId,
                    messageId: message.messageId,
                    prepare: admit,
                  },
            ),
          ),
        ),
      ),
    ),
  );
}
