import type { OrchestrationV2ServerCommand } from "@exodus/contracts/execution";
import { resolveProjectProviderInstanceEnabled } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as CommandReceiptStore from "../../journal/CommandReceiptStore.ts";
import type * as Orchestrator from "../../commands/router/Orchestrator.ts";
import { DispatchModeLimit } from "../../policy/DispatchModeLimit.ts";
import type * as ServerSettings from "../../../../host/settings/serverSettings.ts";
import {
  ThreadManagementProviderInstanceDisabledError,
  ThreadManagementSiblingCreateError,
  type ThreadManagementCreateSiblingInput,
  type ThreadManagementServiceShape,
} from "./threadManagementTypes.ts";

export const makeThreadDispatch = ({
  orchestrator,
  receipts,
  serverSettings,
}: {
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly receipts: CommandReceiptStore.CommandReceiptStoreV2["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
}) => {
  const assertProviderInstanceEnabled: ThreadManagementServiceShape["assertProviderInstanceEnabled"] =
    (input) =>
      receipts.getByCommandId(input.commandId).pipe(
        Effect.orElseSucceed(() => Option.none()),
        Effect.flatMap((receipt) =>
          Option.isSome(receipt)
            ? Effect.void
            : serverSettings.getSettings.pipe(
                Effect.orDie,
                Effect.flatMap((current) =>
                  resolveProjectProviderInstanceEnabled(current, input.projectId, input.instanceId)
                    ? Effect.void
                    : new ThreadManagementProviderInstanceDisabledError({
                        projectId: input.projectId,
                        instanceId: input.instanceId,
                      }),
                ),
              ),
        ),
      );

  const isProviderInstanceEnabledForProject: ThreadManagementServiceShape["isProviderInstanceEnabledForProject"] =
    (input) =>
      serverSettings.getSettings.pipe(
        Effect.orDie,
        Effect.map((current) =>
          resolveProjectProviderInstanceEnabled(current, input.projectId, input.instanceId),
        ),
      );

  const hasReceipt: ThreadManagementServiceShape["hasReceipt"] = (commandId) =>
    receipts.getByCommandId(commandId).pipe(
      Effect.orElseSucceed(() => Option.none()),
      Effect.map(Option.isSome),
    );

  const assertDispatchTargetEnabled = (command: OrchestrationV2ServerCommand) => {
    switch (command.type) {
      case "thread.metadata.update":
        return command.continuation === undefined
          ? Effect.void
          : orchestrator.getThreadRecords(command.threadId, []).pipe(
              Effect.flatMap((projection) =>
                assertProviderInstanceEnabled({
                  projectId: projection.thread.projectId,
                  commandId: command.commandId,
                  instanceId: projection.thread.modelSelection.instanceId,
                }),
              ),
            );
      case "message.dispatch":
        return orchestrator.getThreadRecords(command.threadId, []).pipe(
          Effect.flatMap((projection) =>
            assertProviderInstanceEnabled({
              projectId: projection.thread.projectId,
              commandId: command.commandId,
              instanceId: (command.modelSelection ?? projection.thread.modelSelection).instanceId,
            }),
          ),
        );
      case "prepared-run.release":
      case "prepared-run.retry":
        return orchestrator
          .getThreadRecords(command.threadId, ["runs"], { runIds: [command.runId] })
          .pipe(
            Effect.flatMap((projection) => {
              const run = projection.runs.find((candidate) => candidate.id === command.runId);
              return run === undefined
                ? Effect.void
                : assertProviderInstanceEnabled({
                    projectId: projection.thread.projectId,
                    commandId: command.commandId,
                    instanceId: run.providerInstanceId,
                  });
            }),
          );
      default:
        return Effect.void;
    }
  };

  const requestDelegatedTask: ThreadManagementServiceShape["requestDelegatedTask"] = (
    command,
    snapshotId,
  ) =>
    orchestrator.getThreadRecords(command.parentThreadId, []).pipe(
      Effect.flatMap((parent) =>
        assertProviderInstanceEnabled({
          projectId: "projectId" in command ? command.projectId : parent.thread.projectId,
          commandId: command.commandId,
          instanceId: command.modelSelection.instanceId,
        }),
      ),
      Effect.andThen(orchestrator.requestDelegatedTask(command, snapshotId)),
    );

  const dispatch: ThreadManagementServiceShape["dispatch"] = (command) =>
    assertDispatchTargetEnabled(command).pipe(Effect.andThen(orchestrator.dispatch(command)));

  return {
    assertProviderInstanceEnabled,
    isProviderInstanceEnabledForProject,
    hasReceipt,
    requestDelegatedTask,
    dispatch,
    createSiblingThread: makeCreateSiblingThread({
      dispatch,
      getThreadRecords: orchestrator.getThreadRecords,
    }),
  };
};

const siblingCreateFailed = (
  phase: ThreadManagementSiblingCreateError["phase"],
  index: number,
  cause: unknown,
) => new ThreadManagementSiblingCreateError({ phase, index, cause });

const makeCreateSiblingThread = ({
  dispatch,
  getThreadRecords,
}: {
  readonly dispatch: ThreadManagementServiceShape["dispatch"];
  readonly getThreadRecords: Orchestrator.OrchestratorV2["Service"]["getThreadRecords"];
}): ThreadManagementServiceShape["createSiblingThread"] =>
  Effect.fn("ThreadManagementService.createSiblingThread")(function* (
    input: ThreadManagementCreateSiblingInput,
  ) {
    const created = yield* dispatch({
      type: "thread.create",
      createdBy: input.createdBy,
      creationSource: input.creationSource,
      commandId: input.commandId,
      threadId: input.threadId,
      projectId: input.projectId,
      title: input.title,
      ...(input.titleRenamed ? { titleRenamed: true } : {}),
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      branch: input.branch,
      worktreePath: input.worktreePath,
      ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
      ...(input.initialMessage === undefined ? {} : { initialMessage: input.initialMessage }),
    }).pipe(Effect.mapError((cause) => siblingCreateFailed("create", input.index, cause)));
    const resolved = yield* getThreadRecords(input.threadId, []).pipe(
      Effect.mapError((cause) => siblingCreateFailed("create", input.index, cause)),
    );
    if (
      input.initialMessage !== undefined &&
      !created.storedEvents.some(({ event }) => event.type === "run.created")
    ) {
      const currentParent = (yield* getThreadRecords(input.parentThreadId, []).pipe(
        Effect.mapError((cause) => siblingCreateFailed("start", input.index, cause)),
      )).thread;
      const refused = yield* Ref.make<
        | {
            readonly threadId: typeof input.threadId;
            readonly mode: "runtime" | "interaction";
            readonly runtimeMode: typeof currentParent.runtimeMode;
            readonly interactionMode: typeof currentParent.interactionMode;
          }
        | undefined
      >(undefined);
      yield* dispatch({
        ...input.initialMessage,
        type: "message.dispatch",
        createdBy: input.createdBy,
        creationSource: input.creationSource,
        commandId: input.dispatchCommandId,
        threadId: input.threadId,
        modelSelection: resolved.thread.modelSelection,
        dispatchMode: { type: "start_immediately" },
      }).pipe(
        Effect.provideService(DispatchModeLimit, {
          runtimeMode: currentParent.runtimeMode,
          interactionMode: currentParent.interactionMode,
          refused,
        }),
        Effect.catch((cause) =>
          Effect.flatMap(Ref.get(refused), (refusal) =>
            Effect.fail(
              refusal !== undefined
                ? siblingCreateFailed("start", input.index, refusal)
                : cause._tag === "ThreadManagementProviderInstanceDisabledError"
                  ? cause
                  : siblingCreateFailed("start", input.index, cause),
            ),
          ),
        ),
      );
    }
    const projection = yield* getThreadRecords(input.threadId, ["runs"]).pipe(
      Effect.mapError((cause) => siblingCreateFailed("record", input.index, cause)),
    );
    const run = projection.runs.at(-1);
    yield* dispatch({
      type: "thread.created.record",
      commandId: input.recordCommandId,
      parentThreadId: input.parentThreadId,
      parentRunId: input.parentRunId,
      parentNodeId: input.parentNodeId,
      targetThreadId: input.threadId,
      targetRunId: run?.id ?? null,
    }).pipe(Effect.mapError((cause) => siblingCreateFailed("record", input.index, cause)));
    return {
      thread: projection.thread,
      run,
      modelSelection: resolved.thread.modelSelection,
    };
  });
