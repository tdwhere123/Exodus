import {
  CommandId,
  isOrchestrationV2WorkActive,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
} from "@t3tools/contracts";
import type * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";

import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import {
  decideGuestShareCommand,
  releasedGuestAttachmentIds,
  type GuestShareCommand,
} from "../../policy/GuestShareDecider.ts";
import type { ProjectStoreV2 } from "../../projects/ProjectStore.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import { planThreadDeletion } from "../ThreadDeletion.ts";
import {
  emitCommandEvent,
  getProjectionWithPendingCommandEvents,
  loadCommandProjection,
} from "../context.ts";
import {
  mapDispatchError,
  mapProjectionError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorThreadAlreadyExistsError,
  type OrchestratorV2Error,
} from "../errors.ts";
import { withPullRequestWatch } from "./pullRequestLinks.ts";
import type { ThreadLinkMutationCommand } from "./threadLinks.ts";
import {
  emitProviderSessionDetaches,
  liveProviderSessionsForIds,
  type ThreadMetadataMutationCommand,
} from "./threadMetadata.ts";
import type { ThreadOrganizationMutationCommand } from "./threadOrganization.ts";

export const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

export type ThreadLifecycleMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  { readonly type: "thread.archive" | "thread.unarchive" }
>;

export type ThreadMutationCommand =
  | ThreadLifecycleMutationCommand
  | ThreadOrganizationMutationCommand
  | ThreadMetadataMutationCommand
  | ThreadLinkMutationCommand;

const rejectDispatch = (
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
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

export const hasRunningDelegatedTasks = (subagents: ReadonlyArray<OrchestrationV2Subagent>) =>
  subagents.some(
    (task) =>
      task.origin === "app_owned" &&
      task.childThreadId !== null &&
      isOrchestrationV2WorkActive(task.status),
  );

export function releaseGuestAttachments(
  command: { readonly commandId: CommandId; readonly threadId: ThreadId },
  before: OrchestrationV2AppThread["guestShare"],
  after: OrchestrationV2AppThread["guestShare"],
  effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
) {
  const attachmentIds = releasedGuestAttachmentIds(before ?? null, after ?? null);
  return attachmentIds.length === 0
    ? Effect.void
    : Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:guest-attachment.cleanup`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "attachment.cleanup", attachmentIds, skipReferenced: true },
        } satisfies PendingOrchestrationEffectV2,
      ]);
}

export interface ThreadLifecycleCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly projects: ProjectStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly dispatchThreadLinkMutation: (
    command: ThreadLinkMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchThreadOrganizationMutation: (
    command: ThreadOrganizationMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly dispatchThreadMetadataMutation: (
    command: ThreadMetadataMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) => Effect.Effect<void, OrchestratorV2Error>;
  readonly closePendingLinkRequests: (input: {
    readonly command: OrchestrationV2ServerCommand;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly threadId: ThreadId;
    readonly now: DateTime.Utc;
  }) => Effect.Effect<void, OrchestratorV2Error>;
  readonly disposeAllDelegatedCompletionCohorts: (input: {
    readonly command: OrchestrationV2Command;
    readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
    readonly projection: Pick<
      OrchestrationV2ThreadProjection,
      "runs" | "subagents" | "messages" | "nodes" | "attempts"
    >;
    readonly now: DateTime.Utc;
    readonly cancelQueuedDelivery?: boolean;
  }) => Effect.Effect<void, OrchestratorV2Error>;
}

export function makeThreadLifecycleCommands(deps: ThreadLifecycleCommandDeps) {
  const {
    projectionStore,
    projects,
    idAllocator,
    dispatchThreadLinkMutation,
    dispatchThreadOrganizationMutation,
    dispatchThreadMetadataMutation,
    closePendingLinkRequests,
    disposeAllDelegatedCompletionCohorts,
  } = deps;

  const dispatchThreadCreate = Effect.fn("orchestrationV2.dispatch.threadCreate")(function* (
    command: Extract<OrchestrationV2Command, { readonly type: "thread.create" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    yield* Effect.annotateCurrentSpan({
      "orchestration_v2.command_id": command.commandId,
      "orchestration_v2.command_type": command.type,
      "orchestration_v2.thread_id": command.threadId,
      "orchestration_v2.driver": command.modelSelection.instanceId,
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
    const thread: OrchestrationV2AppThread = {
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

  const dispatchGuestShare = Effect.fn("orchestrationV2.dispatch.guestShare")(function* (
    command: GuestShareCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const projection = yield* projectionStore
      .getThreadRecords(command.threadId, [])
      .pipe(mapProjectionError(command.threadId));
    const thread = projection.thread;
    const now = yield* DateTime.now;
    const decided =
      thread.deletedAt !== null
        ? Result.fail(`Thread ${command.threadId} is deleted.`)
        : decideGuestShareCommand({ thread, command, now });
    if (Result.isFailure(decided)) {
      return yield* rejectDispatch(command, decided.failure);
    }
    if (decided.success === thread) return;
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.guest-share-updated",
      threadId: command.threadId,
      providerInstanceId: thread.providerInstanceId,
      occurredAt: now,
      payload: decided.success,
    });
    yield* releaseGuestAttachments(command, thread.guestShare, decided.success.guestShare, effects);
  });

  const dispatchThreadProjectAdoptFolder = Effect.fn(
    "orchestrationV2.dispatch.threadProjectAdoptFolder",
  )(function* (
    command: Extract<
      OrchestrationV2ServerCommand,
      { readonly type: "thread.project.adopt-folder" }
    >,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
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
    const current = yield* projects.get(thread.projectId).pipe(mapDispatchError(command));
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

  const cancelArchivedThreadWork = Effect.fnUntraced(function* (
    command: Extract<ThreadLifecycleMutationCommand, { readonly type: "thread.archive" }>,
    now: DateTime.Utc,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
  ) {
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "attempts", "nodes", "subagents", "messages"],
      { turnItemTypes: [], messageRoles: ["user"] },
    );
    const emitEvent = emitCommandEvent(idAllocator, events, command);
    const activeRunIds = new Set(
      projection.runs
        .filter((run) => run.status === "queued" || run.status === "preparing")
        .map((run) => run.id),
    );
    const preparingRuns = projection.runs.filter((run) => run.status === "preparing");
    const preparationItems =
      preparingRuns.length === 0
        ? []
        : (yield* loadCommandProjection(projectionStore, command, ["turnItems"], {
            turnItemTypes: ["command_execution"],
            turnItemRunIds: preparingRuns.map((run) => run.id),
          })).turnItems;
    for (const run of projection.runs.filter((candidate) => activeRunIds.has(candidate.id))) {
      yield* emitEvent({
        type: "run.updated",
        threadId: command.threadId,
        runId: run.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...run, status: "cancelled", queuePosition: null, completedAt: now },
      });
    }
    for (const run of preparingRuns) {
      const preparationItem = preparationItems.find(
        (item) =>
          item.runId === run.id &&
          item.type === "command_execution" &&
          item.input === WORKSPACE_PREPARATION_INPUT &&
          item.status === "running",
      );
      if (preparationItem === undefined) continue;
      yield* emitEvent({
        type: "turn-item.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: preparationItem.nodeId ?? undefined,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: {
          ...preparationItem,
          status: "cancelled",
          title: "Workspace preparation cancelled",
          completedAt: now,
          updatedAt: now,
        },
      });
    }
    for (const attempt of projection.attempts.filter(
      (candidate) =>
        activeRunIds.has(candidate.runId) &&
        (candidate.status === "pending" || candidate.status === "running"),
    )) {
      const run = projection.runs.find((candidate) => candidate.id === attempt.runId)!;
      yield* emitEvent({
        type: "run-attempt.updated",
        threadId: command.threadId,
        runId: attempt.runId,
        nodeId: attempt.rootNodeId,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...attempt, status: "cancelled", completedAt: now },
      });
    }
    for (const node of projection.nodes.filter(
      (candidate) =>
        candidate.runId !== null &&
        activeRunIds.has(candidate.runId) &&
        ["pending", "running", "waiting"].includes(candidate.status),
    )) {
      const run = projection.runs.find((candidate) => candidate.id === node.runId)!;
      yield* emitEvent({
        type: "node.updated",
        threadId: command.threadId,
        runId: run.id,
        nodeId: node.id,
        providerInstanceId: run.providerInstanceId,
        occurredAt: now,
        payload: { ...node, status: "cancelled", completedAt: now },
      });
    }
    yield* disposeAllDelegatedCompletionCohorts({
      command,
      events,
      projection: yield* getProjectionWithPendingCommandEvents(
        projectionStore,
        command.threadId,
        events,
      ),
      now,
      cancelQueuedDelivery: false,
    });
  });

  const dispatchArchiveMutation = Effect.fnUntraced(function* (
    command: ThreadLifecycleMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (command.type === "thread.unarchive") {
      if (thread.archivedAt === null) {
        return yield* rejectDispatch(command, `Thread ${command.threadId} is not archived.`);
      }
      const now = yield* DateTime.now;
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "thread.unarchived",
        threadId: command.threadId,
        providerInstanceId: thread.providerInstanceId,
        occurredAt: now,
        payload: { ...thread, archivedAt: null, updatedAt: now },
      });
      return;
    }

    if (thread.archivedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is already archived.`);
    }
    const records = yield* projectionStore
      .getThreadRecords(command.threadId, ["subagents"])
      .pipe(mapDispatchError(command));
    if (hasRunningDelegatedTasks(records.subagents)) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} has running delegated tasks. Wait for them or cancel them before archiving.`,
      );
    }

    // Archive stops idle background work; serialized commands prevent starts racing detach.
    const providerContext = yield* projectionStore
      .getThreadProviderContext(command.threadId, undefined)
      .pipe(mapDispatchError(command));
    const liveSessions = liveProviderSessionsForIds(
      providerContext.providerSessions,
      new Set(providerContext.providerSessions.map((session) => session.id)),
    );

    const now = yield* DateTime.now;
    const updatedThread: OrchestrationV2AppThread = {
      ...thread,
      archivedAt: now,
      titleRegeneration: null,
      guestShare: null,
      pullRequests: thread.pullRequests?.map((link) => withPullRequestWatch(link, undefined)),
      updatedAt: now,
    };
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: "thread.archived",
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });
    yield* releaseGuestAttachments(command, thread.guestShare, updatedThread.guestShare, effects);
    yield* cancelArchivedThreadWork(command, now, events);
    yield* closePendingLinkRequests({ command, events, threadId: command.threadId, now });
    if (liveSessions.length > 0) {
      yield* emitProviderSessionDetaches({
        idAllocator,
        command,
        liveSessions,
        reason: "Thread archived.",
        revokeMcpCredential: true,
        now,
        events,
        effects,
      });
    }
    yield* Ref.update(effects, (existing) => [
      ...existing,
      {
        id: `effect:${command.commandId}:terminal.cleanup`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: { type: "terminal.cleanup" },
      } satisfies PendingOrchestrationEffectV2,
    ]);
  });

  const dispatchThreadMutation = Effect.fn("orchestrationV2.dispatch.threadMutation")(function* (
    command: ThreadMutationCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const thread = yield* projectionStore
      .getThread(command.threadId)
      .pipe(mapProjectionError(command.threadId));
    if (thread.deletedAt !== null) {
      return yield* rejectDispatch(command, `Thread ${command.threadId} is deleted.`);
    }

    switch (command.type) {
      case "thread.pull-request.link":
      case "thread.pull-request.unlink":
      case "thread.pull-request-link.sync":
      case "thread.issue.link":
      case "thread.issue.unlink":
      case "thread.pull-request.watch":
      case "thread.pull-request-watch.sync":
      case "thread.pull-request-watch.checks-reopen":
      case "thread.pull-request.sync":
        return yield* dispatchThreadLinkMutation(command, thread, events);
      case "thread.archive":
      case "thread.unarchive":
        return yield* dispatchArchiveMutation(command, thread, events, effects);
      case "thread.settle":
      case "thread.unsettle":
      case "thread.snooze":
      case "thread.unsnooze":
      case "thread.auto-settle.set":
      case "thread.pin":
      case "thread.unpin":
      case "thread.pin.reorder":
      case "thread.active.reorder":
      case "thread.tag.set":
      case "thread.mark-unread":
        return yield* dispatchThreadOrganizationMutation(command, thread, events, effects);
      case "thread.metadata.update":
      case "thread.title.regeneration.complete":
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

  /** Side chats live inside their parent, so deleting or archiving the parent takes them too. */
  const liveSideChatIds = Effect.fn("Orchestrator.liveSideChatIds")(
    function* (threadId: ThreadId) {
      const { contextTransfers } = yield* projectionStore
        .getThreadRecords(threadId, ["contextTransfers"])
        .pipe(
          Effect.catchTags({
            ProjectionStoreThreadNotFoundError: () => Effect.succeed({ contextTransfers: [] }),
          }),
        );
      const sideChatIds: Array<ThreadId> = [];
      for (const transfer of contextTransfers) {
        if (transfer.type !== "fork" || transfer.sourceThreadId !== threadId) continue;
        const child = yield* projectionStore.findThread(transfer.targetThreadId);
        if (child?.lineage.sideChat === true && child.deletedAt === null) {
          sideChatIds.push(child.id);
        }
      }
      return sideChatIds;
    },
    (effect, threadId) =>
      effect.pipe(Effect.mapError((cause) => new OrchestratorProjectionError({ threadId, cause }))),
  );

  // These handlers share the enclosing command dispatch span.
  const dispatchThreadAutoSettle = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.auto-settle" }>,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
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

  const dispatchThreadDelete = Effect.fnUntraced(function* (
    command: Extract<OrchestrationV2ServerCommand, { readonly type: "thread.delete" }>,
    sideChatIds: ReadonlyArray<ThreadId>,
  ) {
    const now = yield* DateTime.now;
    const planDeletion = Effect.fn("Orchestrator.planDeletion")(function* (
      deletion: typeof command,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(deletion.threadId, [
          "runs",
          "attempts",
          "nodes",
          "runtimeRequests",
          "subagents",
          "providerSessions",
        ])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: deletion.threadId, cause }),
          ),
        );
      return yield* mapDispatchError(command)(
        planThreadDeletion({
          command: deletion,
          projection,
          attachmentIds: yield* projectionStore
            .getThreadAttachmentIds(deletion.threadId)
            .pipe(mapDispatchError(command)),
          now,
          idAllocator,
        }),
      );
    });
    // Checked under the thread lock: a message sent since the client looked keeps the thread.
    if (command.onlyIfUnused === true) {
      const usage = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs", "messages"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      if (usage.runs.length > 0 || usage.messages.length > 0) {
        return { events: [], effects: [] };
      }
    }
    // The dispatch wrapper holds each side chat's lock, so none can commit after this plan.
    const plans = [
      yield* planDeletion(command),
      ...(yield* Effect.forEach(sideChatIds, (threadId) =>
        planDeletion({
          ...command,
          commandId: CommandId.make(`${command.commandId}:side-chat:${threadId}`),
          threadId,
        }),
      )),
    ];
    return {
      events: plans.flatMap((plan) => plan.events),
      effects: plans.flatMap((plan) => plan.effects),
    };
  });

  const dispatchThreadArchiveCascade = Effect.fnUntraced(function* (
    command: ThreadLifecycleMutationCommand,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    sideChatIds: ReadonlyArray<ThreadId>,
  ) {
    const parentArchivedAt = (yield* findThread(command.threadId))?.archivedAt ?? null;
    yield* dispatchThreadMutation(command, events, effects);
    // Unarchive restores the side chats this parent's archive took, not ones archived before it.
    for (const threadId of sideChatIds) {
      const sideChatArchivedAt = (yield* findThread(threadId))?.archivedAt ?? null;
      const follows =
        command.type === "thread.archive"
          ? sideChatArchivedAt === null
          : sideChatArchivedAt !== null &&
            parentArchivedAt !== null &&
            DateTime.toEpochMillis(sideChatArchivedAt) >= DateTime.toEpochMillis(parentArchivedAt);
      if (!follows) continue;
      // Archive refuses a side chat still waiting on delegated tasks, so it stays active.
      if (command.type === "thread.archive") {
        const { subagents } = yield* projectionStore
          .getThreadRecords(threadId, ["subagents"])
          .pipe(mapDispatchError(command));
        if (hasRunningDelegatedTasks(subagents)) continue;
      }
      yield* dispatchThreadMutation(
        {
          ...command,
          commandId: CommandId.make(`${command.commandId}:side-chat:${threadId}`),
          threadId,
        },
        events,
        effects,
      );
    }
  });

  return {
    dispatchThreadCreate,
    findThread,
    liveSideChatIds,
    dispatchThreadAutoSettle,
    dispatchThreadDelete,
    dispatchThreadArchiveCascade,
    dispatchGuestShare,
    dispatchThreadProjectAdoptFolder,
    dispatchThreadMutation,
  };
}
