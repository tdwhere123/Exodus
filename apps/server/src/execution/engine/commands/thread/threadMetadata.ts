import type { CommandId, MessageId, ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Command,
  OrchestrationV2DomainEvent,
  OrchestrationV2ServerCommand,
  OrchestrationV2ThreadProjection,
} from "@exodus/contracts/execution";
import {
  latestRootProviderFailure,
  usageLimitBlockedRun,
} from "@exodus/shared/orchestrationV2ThreadError";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import { isActiveRun } from "../../policy/CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "../../journal/EffectOutbox.ts";
import type { ProjectionStoreV2 } from "../../projection/ProjectionStore.ts";
import type { ProviderAdapterRegistryV2 } from "../../sessions/ProviderAdapterRegistry.ts";
import type { ProviderSessionManagerV2 } from "../../sessions/ProviderSessionManager.ts";
import type {
  ProviderSwitchPlanV2,
  ProviderSwitchServiceV2,
} from "../../sessions/ProviderSwitchService.ts";
import { emitCommandEvent, loadCommandProjection } from "../router/context.ts";
import { commandThreadId } from "../router/dispatchPlan.ts";
import {
  mapDispatchError,
  OrchestratorDispatchError,
  OrchestratorProjectionError,
  OrchestratorProviderAdapterError,
  OrchestratorProviderSelectionBusyError,
} from "../router/errors.ts";
import { withLegacyLinkedPullRequest } from "./pullRequestLinks.ts";

export type ThreadMetadataMutationCommand = Extract<
  OrchestrationV2ServerCommand,
  {
    readonly type:
      | "thread.metadata.update"
      | "thread.title.regeneration.complete"
      | "thread.runtime-mode.set"
      | "thread.interaction-mode.set"
      | "thread.model-selection.set"
      | "provider.switch";
  }
>;

const rejectDispatch = (
  command: Pick<OrchestrationV2ServerCommand, "commandId" | "type">,
  cause: string,
) =>
  new OrchestratorDispatchError({
    commandId: command.commandId,
    commandType: command.type,
    cause,
  });

export function pendingThreadTitleGenerationEffect(
  commandId: CommandId,
  threadId: ThreadId,
  kind:
    | { readonly type: "initial"; readonly messageId: MessageId }
    | { readonly type: "regenerate" },
): PendingOrchestrationEffectV2 {
  return {
    id: `effect:${commandId}:thread-title.generate`,
    commandId,
    threadId,
    request: { type: "thread-title.generate", kind },
  };
}

// Detaching kills background work running inside the provider process.
// Probe even with an empty roster: Claude's native subagents never reach
// pendingBackgroundTasks. Sessions shared across threads probe per thread.
export const sessionHasBackgroundWork = Effect.fn("Orchestrator.sessionHasBackgroundWork")(
  function* (
    providerSessions: ProviderSessionManagerV2["Service"],
    detaching: OrchestrationV2ThreadProjection["providerSessions"][number],
    providerThreads: OrchestrationV2ThreadProjection["providerThreads"],
  ) {
    const session = yield* providerSessions
      .get(detaching.id)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(session)) return false;
    const runtime = session.value;
    const probes =
      !detaching.capabilities.sessions.supportsMultipleProviderThreadsPerSession &&
      runtime.hasPendingBackgroundWork !== undefined
        ? [runtime.hasPendingBackgroundWork]
        : providerThreads.flatMap((providerThread) =>
            providerThread.providerSessionId === detaching.id &&
            runtime.hasPendingBackgroundWorkForThread !== undefined
              ? [runtime.hasPendingBackgroundWorkForThread(providerThread)]
              : [],
          );
    for (const probe of probes) {
      // A failed probe cannot confirm that the work ended.
      if (yield* probe.pipe(Effect.catchCause(() => Effect.succeed(true)))) return true;
    }
    return false;
  },
);

export const emitProviderSessionDetaches = Effect.fnUntraced(function* (input: {
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly command: OrchestrationV2ServerCommand;
  readonly liveSessions: ReadonlyArray<OrchestrationV2ThreadProjection["providerSessions"][number]>;
  readonly reason: string;
  readonly revokeMcpCredential?: boolean;
  readonly now: DateTime.Utc;
  readonly events: Ref.Ref<Array<OrchestrationV2DomainEvent>>;
  readonly effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>;
}) {
  const { idAllocator, command, liveSessions, reason, revokeMcpCredential, now, events, effects } =
    input;
  const threadId = commandThreadId(command);
  yield* Effect.forEach(
    liveSessions,
    (session) =>
      Effect.gen(function* () {
        yield* emitCommandEvent(
          idAllocator,
          events,
          command,
        )({
          type: "provider-session.detached",
          threadId,
          driver: session.driver,
          providerInstanceId: session.providerInstanceId,
          occurredAt: now,
          payload: { providerSessionId: session.id, detachedAt: now, reason },
        });
        const pendingEffect = {
          id: `effect:${command.commandId}:provider-session.detach:${session.id}`,
          commandId: command.commandId,
          threadId,
          request: {
            type: "provider-session.detach",
            providerSessionId: session.id,
            detail: reason,
            // Terminal detaches revoke MCP credentials; reattachments need other detach reasons to preserve them.
            ...(revokeMcpCredential ? { revokeMcpCredential: true } : {}),
          },
        } satisfies PendingOrchestrationEffectV2;
        yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
      }),
    { concurrency: 1, discard: true },
  );
});

export function liveProviderSessionsForIds(
  providerSessions: OrchestrationV2ThreadProjection["providerSessions"],
  detachSessionIds: ReadonlySet<string>,
) {
  return providerSessions.filter(
    (session) =>
      detachSessionIds.has(session.id) &&
      session.status !== "stopped" &&
      session.status !== "error",
  );
}

function applyMetadataUpdate(
  thread: OrchestrationV2AppThread,
  command: Extract<ThreadMetadataMutationCommand, { readonly type: "thread.metadata.update" }>,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  const previousRecovery =
    thread.limitRecovery?.runId === command.limitRecovery?.runId &&
    thread.limitRecovery?.resetAt === command.limitRecovery?.resetAt
      ? thread.limitRecovery
      : null;
  const limitRecovery =
    command.limitRecovery === undefined
      ? thread.limitRecovery
      : command.limitRecovery === null
        ? null
        : {
            ...command.limitRecovery,
            autoResume: command.limitRecovery.autoResume ?? previousRecovery?.autoResume ?? false,
            snooze: command.limitRecovery.snooze ?? previousRecovery?.snooze ?? false,
            requestId: command.commandId,
          };
  return {
    ...thread,
    ...(command.title === undefined ? {} : { title: command.title, titleRenamed: true }),
    ...(command.limitRecovery === undefined ? {} : { limitRecovery }),
    ...(command.limitRecovery !== undefined &&
    limitRecovery?.snooze === true &&
    Date.parse(limitRecovery.resetAt) > DateTime.toEpochMillis(now)
      ? {
          snoozedUntil: DateTime.makeUnsafe(limitRecovery.resetAt),
          // Recovery updates acknowledge the same stopped run; their timestamps must not trigger fresh failure wakes.
          snoozedAt: now,
        }
      : command.limitRecovery !== undefined &&
          thread.limitRecovery?.snooze &&
          thread.snoozedUntil != null &&
          DateTime.toEpochMillis(thread.snoozedUntil) === Date.parse(thread.limitRecovery.resetAt)
        ? { snoozedUntil: null, snoozedAt: null, lastSnoozeWakeAt: now }
        : {}),
    ...(command.branch === undefined ? {} : { branch: command.branch }),
    ...(command.worktreePath === undefined ? {} : { worktreePath: command.worktreePath }),
    ...(command.linkedPullRequest === undefined
      ? {}
      : withLegacyLinkedPullRequest(thread, command.linkedPullRequest, now)),
    ...(command.regenerateTitle === true
      ? { titleRegeneration: { requestId: command.commandId, startedAt: now } }
      : command.regenerateTitle === false || command.title !== undefined
        ? { titleRegeneration: null }
        : {}),
    updatedAt: now,
  };
}

function applyMetadataMutation(
  thread: OrchestrationV2AppThread,
  command: ThreadMetadataMutationCommand,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  switch (command.type) {
    case "thread.metadata.update":
      return applyMetadataUpdate(thread, command, now);
    case "thread.title.regeneration.complete":
      return thread.titleRegeneration?.requestId === command.requestId
        ? {
            ...thread,
            ...(command.title === undefined ? {} : { title: command.title, titleRenamed: false }),
            ...(command.outcome === undefined
              ? {}
              : {
                  lastTitleRegeneration: {
                    ...command.outcome,
                    requestId: command.requestId,
                    completedAt: now,
                  },
                }),
            titleRegeneration: null,
            updatedAt: now,
          }
        : thread;
    case "thread.runtime-mode.set":
      return { ...thread, runtimeMode: command.runtimeMode, updatedAt: now };
    case "thread.interaction-mode.set":
      return { ...thread, interactionMode: command.interactionMode, updatedAt: now };
    case "thread.model-selection.set":
    case "provider.switch":
      return {
        ...thread,
        providerInstanceId: command.modelSelection.instanceId,
        modelSelection: command.modelSelection,
        updatedAt: now,
      };
  }
}

function threadMetadataEventType(
  command: ThreadMetadataMutationCommand,
  thread: OrchestrationV2AppThread,
) {
  switch (command.type) {
    case "thread.metadata.update":
    case "thread.title.regeneration.complete":
      return "thread.metadata-updated" as const;
    case "thread.runtime-mode.set":
      return "thread.runtime-mode-updated" as const;
    case "thread.interaction-mode.set":
      return "thread.interaction-mode-updated" as const;
    case "thread.model-selection.set":
      return thread.providerInstanceId === command.modelSelection.instanceId
        ? ("thread.model-selection-updated" as const)
        : ("thread.provider-switched" as const);
    case "provider.switch":
      return "thread.provider-switched" as const;
  }
}

function metadataDetachReason(command: ThreadMetadataMutationCommand): string {
  switch (command.type) {
    case "thread.metadata.update":
      return "Workspace changed.";
    case "thread.runtime-mode.set":
      return "Runtime mode changed.";
    default:
      return "Provider or model selection changed.";
  }
}

export interface ThreadMetadataCommandDeps {
  readonly projectionStore: ProjectionStoreV2["Service"];
  readonly idAllocator: IdAllocator.IdAllocatorV2["Service"];
  readonly providerAdapters: ProviderAdapterRegistryV2["Service"];
  readonly providerSessions: ProviderSessionManagerV2["Service"];
  readonly providerSwitchService: ProviderSwitchServiceV2["Service"];
}

export function makeThreadMetadataCommands(deps: ThreadMetadataCommandDeps) {
  const {
    projectionStore,
    idAllocator,
    providerAdapters,
    providerSessions,
    providerSwitchService,
  } = deps;

  const dispatchProviderSessionDetach = Effect.fn("orchestrationV2.dispatch.providerSessionDetach")(
    function* (
      command: Extract<OrchestrationV2Command, { readonly type: "provider-session.detach" }>,
      events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
      effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
    ) {
      const projection = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerSessions"])
        .pipe(
          Effect.mapError(
            (cause) => new OrchestratorProjectionError({ threadId: command.threadId, cause }),
          ),
        );
      const session = projection.providerSessions.find(
        (candidate) => candidate.id === command.providerSessionId,
      );
      if (session === undefined) {
        return yield* rejectDispatch(
          command,
          `Provider session ${command.providerSessionId} does not belong to thread ${command.threadId}.`,
        );
      }
      const now = yield* DateTime.now;
      yield* emitCommandEvent(
        idAllocator,
        events,
        command,
      )({
        type: "provider-session.detached",
        threadId: command.threadId,
        driver: session.driver,
        providerInstanceId: session.providerInstanceId,
        occurredAt: now,
        payload: {
          providerSessionId: session.id,
          detachedAt: now,
          ...(command.reason === undefined ? {} : { reason: command.reason }),
        },
      });
      const pendingEffect = {
        id: `effect:${command.commandId}:provider-session.detach:${command.providerSessionId}`,
        commandId: command.commandId,
        threadId: command.threadId,
        request: {
          type: "provider-session.detach",
          providerSessionId: command.providerSessionId,
          ...(command.reason === undefined ? {} : { detail: command.reason }),
        },
      } satisfies PendingOrchestrationEffectV2;
      yield* Ref.update(effects, (existing) => [...existing, pendingEffect]);
    },
  );

  const validateMetadataPreconditions = Effect.fnUntraced(function* (
    command: Extract<ThreadMetadataMutationCommand, { readonly type: "thread.metadata.update" }>,
    thread: OrchestrationV2AppThread,
  ) {
    if (
      command.expectedWorktreePath !== undefined &&
      command.expectedWorktreePath !== thread.worktreePath
    ) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} worktree changed before the metadata update could be applied.`,
      );
    }
    if (command.expectedBranch !== undefined && command.expectedBranch !== thread.branch) {
      return yield* rejectDispatch(
        command,
        `Thread ${command.threadId} branch changed before the metadata update could be applied.`,
      );
    }
    if (command.expectedEmpty === true) {
      const records = yield* projectionStore
        .getThreadRecords(command.threadId, ["runs"])
        .pipe(mapDispatchError(command));
      const messageCount = yield* projectionStore
        .getMessageCount(command.threadId)
        .pipe(mapDispatchError(command));
      if (messageCount > 0 || records.runs.length > 0) {
        return yield* rejectDispatch(command, `Thread ${command.threadId} is no longer empty.`);
      }
    }
  });

  const validateLimitRecoveryUpdate = Effect.fnUntraced(function* (
    command: Extract<ThreadMetadataMutationCommand, { readonly type: "thread.metadata.update" }>,
    thread: OrchestrationV2AppThread,
    now: DateTime.Utc,
  ) {
    if (command.limitRecovery == null) return;
    const projection = yield* loadCommandProjection(
      projectionStore,
      command,
      ["runs", "runtimeRequests", "turnItems"],
      { turnItemTypes: ["error"] },
    );
    const run = usageLimitBlockedRun(projection.runs, projection.turnItems, null);
    const failure = latestRootProviderFailure(run, projection.turnItems);
    const resetMs = Date.parse(command.limitRecovery.resetAt);
    if (command.limitRecovery.snooze === true && resetMs <= DateTime.toEpochMillis(now)) {
      return yield* rejectDispatch(
        command,
        "The reset time has passed. Retry the thread manually.",
      );
    }
    if (thread.settledOverride === "settled") {
      return yield* rejectDispatch(
        command,
        "The thread is settled. Un-settle it to resume at the reset.",
      );
    }
    if (
      !Number.isFinite(resetMs) ||
      thread.archivedAt !== null ||
      run?.id !== command.limitRecovery.runId ||
      failure?.class !== "usage_limit" ||
      failure.resetAt !== command.limitRecovery.resetAt ||
      resetMs <= DateTime.toEpochMillis(run.completedAt ?? run.requestedAt) ||
      projection.runtimeRequests.some((request) => request.status === "pending")
    ) {
      return yield* rejectDispatch(
        command,
        "The provider limit changed before recovery could be configured.",
      );
    }
  });

  const resolveDetachPlan = Effect.fnUntraced(function* (
    command: ThreadMetadataMutationCommand,
    thread: OrchestrationV2AppThread,
  ) {
    const needsProviderState =
      command.type === "thread.runtime-mode.set" ||
      command.type === "thread.model-selection.set" ||
      command.type === "provider.switch" ||
      (command.type === "thread.metadata.update" &&
        command.worktreePath !== undefined &&
        command.worktreePath !== thread.worktreePath);
    if (!needsProviderState) {
      return {
        providerSwitchPlan: null as ProviderSwitchPlanV2 | null,
        liveSessions: [] as OrchestrationV2ThreadProjection["providerSessions"],
      };
    }
    const providerContext = yield* projectionStore
      .getThreadProviderContext(
        command.threadId,
        command.type === "thread.model-selection.set" || command.type === "provider.switch"
          ? command.modelSelection.instanceId
          : undefined,
      )
      .pipe(mapDispatchError(command));
    let providerSwitchPlan: ProviderSwitchPlanV2 | null = null;
    if (command.type === "thread.model-selection.set" || command.type === "provider.switch") {
      yield* providerAdapters.get(command.modelSelection.instanceId).pipe(
        Effect.mapError(
          (cause) =>
            new OrchestratorProviderAdapterError({
              commandId: command.commandId,
              providerInstanceId: command.modelSelection.instanceId,
              cause,
            }),
        ),
      );
      const plan = yield* providerSwitchService
        .plan({
          projection: providerContext,
          targetModelSelection: command.modelSelection,
        })
        .pipe(mapDispatchError(command));
      if (plan.instanceChanged || plan.releaseProviderSessionIds.length > 0) {
        const projection = yield* loadCommandProjection(projectionStore, command, ["runs"], {
          turnItemTypes: [],
        });
        if (projection.runs.some(isActiveRun)) {
          return yield* new OrchestratorProviderSelectionBusyError({
            commandId: command.commandId,
            threadId: command.threadId,
          });
        }
      }
      providerSwitchPlan = plan;
    }
    const detachSessionIds: ReadonlySet<string> = new Set(
      command.type === "thread.metadata.update"
        ? providerContext.providerSessions.map((session) => session.id)
        : command.type === "thread.runtime-mode.set"
          ? providerContext.providerSessions
              .filter(
                (session) => !session.capabilities.sessions.supportsRuntimeModeSwitchInSession,
              )
              .map((session) => session.id)
          : (providerSwitchPlan?.releaseProviderSessionIds ?? []),
    );
    const liveSessions = liveProviderSessionsForIds(
      providerContext.providerSessions,
      detachSessionIds,
    );
    if (liveSessions.length > 0) {
      // The provider context holds only the active and target provider threads; a session kept
      // busy by an earlier queued hand-off owns neither, so probe every thread of this one.
      const { providerThreads } = yield* projectionStore
        .getThreadRecords(command.threadId, ["providerThreads"], {
          omitSettledSubagentRecords: true,
        })
        .pipe(mapDispatchError(command));
      for (const session of liveSessions) {
        if (yield* sessionHasBackgroundWork(providerSessions, session, providerThreads)) {
          return yield* rejectDispatch(
            command,
            "The current session is still running background agents or commands, and this change would end them. Wait for them to finish, or press Stop, then try again.",
          );
        }
      }
    }
    return { providerSwitchPlan, liveSessions };
  });

  const enqueueInSessionModelSelection = Effect.fnUntraced(function* (
    command: Extract<
      ThreadMetadataMutationCommand,
      { readonly type: "thread.model-selection.set" }
    >,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    const { providerThread, providerTurn } = yield* projectionStore
      .getRunningTurnContext(command.threadId)
      .pipe(mapDispatchError(command));
    const providerSessionId = providerThread?.providerSessionId;
    if (providerThread === undefined || providerTurn === undefined || !providerSessionId) return;
    const session = yield* providerSessions.get(providerSessionId).pipe(mapDispatchError(command));
    if (Option.isSome(session) && session.value.applyModelSelection !== undefined) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.apply-model-selection`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: {
            type: "provider-session.apply-model-selection",
            providerSessionId,
            providerThreadId: providerThread.id,
            modelSelection: command.modelSelection,
          },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }
  });

  const dispatchThreadMetadataMutation = Effect.fnUntraced(function* (
    command: ThreadMetadataMutationCommand,
    thread: OrchestrationV2AppThread,
    events: Ref.Ref<Array<OrchestrationV2DomainEvent>>,
    effects: Ref.Ref<Array<PendingOrchestrationEffectV2>>,
  ) {
    if (command.type === "thread.metadata.update") {
      yield* validateMetadataPreconditions(command, thread);
    }

    const { providerSwitchPlan, liveSessions } = yield* resolveDetachPlan(command, thread);
    const now = yield* DateTime.now;
    if (command.type === "thread.metadata.update") {
      yield* validateLimitRecoveryUpdate(command, thread, now);
    }

    const updatedThread = applyMetadataMutation(thread, command, now);
    yield* emitCommandEvent(
      idAllocator,
      events,
      command,
    )({
      type: threadMetadataEventType(command, thread),
      threadId: command.threadId,
      providerInstanceId: updatedThread.providerInstanceId,
      occurredAt: now,
      payload: updatedThread,
    });

    if (
      command.type === "thread.model-selection.set" &&
      providerSwitchPlan !== null &&
      !providerSwitchPlan.instanceChanged &&
      providerSwitchPlan.releaseProviderSessionIds.length === 0
    ) {
      yield* enqueueInSessionModelSelection(command, effects);
    }

    // Queued even while no session is live: it runs after any in-flight turn start publishes one.
    if (
      (command.type === "thread.metadata.update" ||
        command.type === "thread.title.regeneration.complete") &&
      updatedThread.title !== thread.title
    ) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        {
          id: `effect:${command.commandId}:provider-session.apply-thread-title`,
          commandId: command.commandId,
          threadId: command.threadId,
          request: { type: "provider-session.apply-thread-title", title: updatedThread.title },
        } satisfies PendingOrchestrationEffectV2,
      ]);
    }

    if (command.type === "thread.metadata.update" && command.regenerateTitle === true) {
      yield* Ref.update(effects, (existing) => [
        ...existing,
        pendingThreadTitleGenerationEffect(command.commandId, command.threadId, {
          type: "regenerate",
        }),
      ]);
    }

    if (liveSessions.length > 0) {
      yield* emitProviderSessionDetaches({
        idAllocator,
        command,
        liveSessions,
        reason: metadataDetachReason(command),
        now,
        events,
        effects,
      });
    }
  });

  return {
    dispatchProviderSessionDetach,
    dispatchThreadMetadataMutation,
  };
}
