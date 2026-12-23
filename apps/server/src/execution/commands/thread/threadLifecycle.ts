import type { ThreadId } from "@exodus/contracts/protocol/identity";
import {
  isExecutionWorkActive,
  type ExecutionAppThread,
  type ExecutionCommand,
  type ExecutionDomainEvent,
  type ExecutionServerCommand,
  type ExecutionSubagent,
} from "@exodus/contracts/execution";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { PendingExecutionEffect } from "../../outbox/EffectOutbox.ts";
import type { ProjectStoreV2 } from "../../../workspace/project/store/ProjectStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { emitCommandEvent } from "../router/context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorThreadAlreadyExistsError,
  type OrchestratorV2Error,
} from "../../kernel/commandErrors.ts";
import { type ThreadMetadataMutationCommand } from "./threadMetadata.ts";
import type { ThreadAvailabilityMutationCommand } from "./threadOrganization.ts";

export const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

type ThreadMutationCommand = ThreadAvailabilityMutationCommand | ThreadMetadataMutationCommand;

const rejectDispatch = (
  command: Pick<ExecutionServerCommand, "commandId" | "type">,
  cause: string,
) =>
  new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause,
  });

/** Unfinished runs (including queued) or open requests block moving a thread to another project. */
export function threadHasUnfinishedWork(records: {
  readonly runs: ReadonlyArray<{ readonly status: string }>;
  readonly runtimeRequests: ReadonlyArray<{ readonly status: string }>;
}): boolean {
  return (
    records.runs.some(
      (run) =>
        run.status !== "completed" &&
        run.status !== "failed" &&
        run.status !== "cancelled" &&
        run.status !== "interrupted" &&
        run.status !== "rolled_back",
    ) || records.runtimeRequests.some((request) => request.status === "pending")
  );
}

export const hasRunningDelegatedTasks = (subagents: ReadonlyArray<ExecutionSubagent>) =>
  subagents.some(
    (task) =>
      task.origin === "app_owned" &&
      task.childThreadId !== null &&
      isExecutionWorkActive(task.status),
  );

export interface ThreadLifecycleCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly projects: ProjectStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly dispatchThreadAvailabilityMutation: (
    command: ThreadAvailabilityMutationCommand,
    thread: ExecutionAppThread,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchThreadMetadataMutation: (
    command: ThreadMetadataMutationCommand,
    thread: ExecutionAppThread,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
}

function makeDispatchThreadCreate({ projectionStore, idAllocator }: ThreadLifecycleCommandDeps) {
  return Effect.fn("execution.dispatch.threadCreate")(function* (
    command: Extract<ExecutionCommand, { readonly type: "thread.create" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "execution.command_id": command.commandId,
      "execution.command_type": command.type,
      "execution.thread_id": command.threadId,
      "execution.driver": command.modelSelection.instanceId,
    });

    // Tombstones reserve their ids too; recreating one would overwrite its history.
    const existing = yield* projectionStore
      .findThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (existing !== null) {
      return yield* new OrchestratorThreadAlreadyExistsError({
        commandId: command.commandId,
        threadId: command.threadId,
      });
    }

    const now = yield* DateTime.now;
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const thread: ExecutionAppThread = {
      createdBy: command.createdBy,
      creationSource: command.creationSource,
      id: command.threadId,
      projectId: command.projectId,
      title: command.title,
      ...(command.titleRenamed === true ? { titleRenamed: true } : {}),
      providerInstanceId: command.modelSelection.instanceId,
      modelSelection: command.modelSelection,
      runtimeMode: command.runtimeMode,
      interactionMode: command.interactionMode,
      branch: command.branch,
      worktreePath: command.worktreePath,
      activeProviderThreadId: null,
      pullRequests: [],
      ...(command.linkOrigin === undefined ? {} : { linkOrigin: command.linkOrigin }),
      // Only stamped work names a remote parent, so a client cannot claim one.
      ...(command.linkOrigin === undefined || command.delegatedFrom === undefined
        ? {}
        : { delegatedFrom: command.delegatedFrom }),
      ...(command.workflowRun === undefined ? {} : { workflowRun: command.workflowRun }),
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: command.threadId,
        ...(command.workflowRun === undefined ? {} : { workflowStep: true }),
      },
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      snoozedUntil: null,
      snoozedAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    };

    yield* emitEvent({
      type: "thread.created",
      threadId: command.threadId,
      providerInstanceId: command.modelSelection.instanceId,
      occurredAt: now,
      payload: thread,
    });
    if (command.importedNativeThread !== undefined) {
      yield* emitEvent({
        type: "provider-thread.updated",
        threadId: command.threadId,
        driver: command.importedNativeThread.ref.driver,
        providerInstanceId: command.modelSelection.instanceId,
        occurredAt: now,
        payload: {
          id: idAllocator.derive.providerThread({
            driver: command.importedNativeThread.ref.driver,
            providerInstanceId: command.modelSelection.instanceId,
            nativeThreadId: command.importedNativeThread.ref.nativeId,
          }),
          driver: command.importedNativeThread.ref.driver,
          providerInstanceId: command.modelSelection.instanceId,
          providerSessionId: null,
          appThreadId: command.threadId,
          ownerNodeId: null,
          nativeThreadRef: command.importedNativeThread.ref,
          nativeConversationHeadRef: null,
          status: "not_loaded",
          firstRunOrdinal: null,
          lastRunOrdinal: null,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: null,
          nativeMetadata: command.importedNativeThread.metadata ?? null,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
  });
}

function makeDispatchThreadProjectAdoptFolder({
  projectionStore,
  idAllocator,
  projects,
}: ThreadLifecycleCommandDeps) {
  return Effect.fn("execution.dispatch.threadProjectAdoptFolder")(function* (
    command: Extract<ExecutionServerCommand, { readonly type: "thread.project.adopt-folder" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
  ) {
    const reject = (cause: string) =>
      rejectDispatch(command, `Thread ${command.threadId} ${cause}`);
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, ["runs", "runtimeRequests"], { turnItemTypes: [] })
      .pipe(mapProjectionError(command.threadId));
    const thread = projection.thread;
    if (thread.deletedAt !== null) return yield* reject("is deleted.");
    if (threadHasUnfinishedWork(projection)) {
      return yield* reject("still has work in progress. Finish or stop it first.");
    }
    const current =
      thread.projectId === null
        ? Option.none()
        : yield* projects.get(thread.projectId).pipe(mapDispatchError(command));
    const target = yield* projects.get(command.projectId).pipe(mapDispatchError(command));
    if (Option.isNone(target) || target.value.deletedAt !== null) {
      return yield* reject(`cannot move to missing project ${command.projectId}.`);
    }
    // The thread always lands in the project root, so the move must not change its cwd.
    const cwd = thread.worktreePath ?? Option.getOrUndefined(current)?.workspaceRoot;
    if (cwd !== target.value.workspaceRoot) {
      return yield* reject(`does not work in ${target.value.workspaceRoot}.`);
    }
    const now = yield* DateTime.now;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.metadata-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: { ...thread, projectId: command.projectId, worktreePath: null, updatedAt: now },
    });
  });
}

export function makeThreadLifecycleCommands(deps: ThreadLifecycleCommandDeps) {
  const { projectionStore, dispatchThreadAvailabilityMutation, dispatchThreadMetadataMutation } =
    deps;

  const dispatchThreadMutation = Effect.fn("execution.dispatch.threadMutation")(function* (
    command: ThreadMutationCommand,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (thread.deletedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
    }

    switch (command.type) {
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
        return yield* dispatchThreadAvailabilityMutation(command, thread, events, effects);
      case "thread.metadata.update":
      case "thread.runtime-mode.set":
      case "thread.interaction-mode.set":
      case "thread.model-selection.set":
      case "provider.switch":
        return yield* dispatchThreadMetadataMutation(command, thread, events, effects);
    }
  });

  /** Includes tombstones, which still reserve their id. */
  const findThread = (threadId: ThreadId) =>
    projectionStore
      .findThread(threadId)
      .pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause })));

  // These handlers share the enclosing command dispatch span.
  const dispatchThreadAutoSettle = Effect.fnUntraced(function* (
    command: Extract<ExecutionServerCommand, { readonly type: "thread.auto-settle" }>,
    events: Ref.Ref<Array<ExecutionDomainEvent>>,
    effects: Ref.Ref<Array<PendingExecutionEffect>>,
  ) {
    // Recheck live state; changes and explicit overrides take precedence over the sweep snapshot.
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(
        Effect.mapError(
          (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
        ),
      );
    if (
      thread.settledOverride !== null ||
      DateTime.toEpochMillis(thread.updatedAt) > DateTime.toEpochMillis(command.snapshotAt)
    ) {
      return yield* new OrchestratorDispatchError({
        commandId: command.commandId,
        commandType: command.type,
        cause: `Thread ${command.threadId} changed before automatic settlement.`,
      });
    }
    yield* dispatchThreadMutation(
      {
        type: "thread.settle",
        commandId: command.commandId,
        threadId: command.threadId,
        ...(command.settledAt === undefined ? {} : { settledAt: command.settledAt }),
      },
      events,
      effects,
    );
  });

  return {
    dispatchThreadCreate: makeDispatchThreadCreate(deps),
    findThread,
    dispatchThreadAutoSettle,
    dispatchThreadProjectAdoptFolder: makeDispatchThreadProjectAdoptFolder(deps),
    dispatchThreadMutation,
  };
}
