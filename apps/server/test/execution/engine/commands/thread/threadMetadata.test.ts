import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderSession,
  OrchestrationV2Run,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import type { PendingOrchestrationEffectV2 } from "../../../../../src/execution/engine/journal/EffectOutbox.ts";
import {
  hasRunningDelegatedTasks,
  makeThreadLifecycleCommands,
  threadHasUnfinishedWork,
} from "../../../../../src/execution/engine/commands/thread/threadLifecycle.ts";
import {
  makeThreadMetadataCommands,
  pendingThreadTitleGenerationEffect,
} from "../../../../../src/execution/engine/commands/thread/threadMetadata.ts";
import {
  makeThreadOrganizationCommands,
  makeThreadOrganizationWrites,
  usageLimitHoldsQueue,
} from "../../../../../src/execution/engine/commands/thread/threadOrganization.ts";

const commandId = CommandId.make("cmd:meta-test");
const threadId = ThreadId.make("thread:meta-test");
const projectId = ProjectId.make("project:meta-test");
const otherProjectId = ProjectId.make("project:other-meta-test");
const instanceId = ProviderInstanceId.make("pi");
const driver = ProviderDriverKind.make("pi");
const now = DateTime.makeUnsafe("2026-08-01T12:00:00.000Z");

const baseThread: OrchestrationV2AppThread = {
  createdBy: "user",
  creationSource: "web",
  id: threadId,
  projectId,
  title: "Test thread",
  providerInstanceId: instanceId,
  modelSelection: { instanceId, model: "gpt-5" },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: "/tmp/worktree",
  activeProviderThreadId: null,
  pullRequests: [],
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: threadId,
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

function makeIdAllocator() {
  let seq = 0;
  return {
    allocate: {
      event: () => Effect.sync(() => `evt:${++seq}` as never),
    },
    derive: {
      providerThread: ({ nativeThreadId }: { readonly nativeThreadId: string }) =>
        `pt:${nativeThreadId}` as never,
    },
  } as never;
}

describe("commands/threadLifecycle, threadOrganization & threadMetadata", () => {
  it("checks unfinished work, running delegated tasks, and usage-limit queue holds", () => {
    assert.isTrue(
      threadHasUnfinishedWork({
        runs: [{ status: "queued" }],
        runtimeRequests: [],
      }),
    );
    assert.isTrue(
      threadHasUnfinishedWork({
        runs: [{ status: "completed" }],
        runtimeRequests: [{ status: "pending" }],
      }),
    );
    assert.isFalse(
      threadHasUnfinishedWork({
        runs: [{ status: "completed" }, { status: "cancelled" }],
        runtimeRequests: [{ status: "resolved" }],
      }),
    );

    const activeTask = {
      origin: "app_owned",
      childThreadId: ThreadId.make("thread:child"),
      status: "running",
    } as OrchestrationV2Subagent;
    assert.isTrue(hasRunningDelegatedTasks([activeTask]));
    assert.isFalse(hasRunningDelegatedTasks([{ ...activeTask, status: "completed" }]));

    const failedRun = {
      id: RunId.make("run:limited"),
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection: { instanceId, model: "gpt-5" },
      providerThreadId: null,
      userMessageId: "msg:1" as never,
      rootNodeId: null,
      activeAttemptId: null,
      status: "failed",
      requestedAt: DateTime.subtract(now, { minutes: 5 }),
      startedAt: DateTime.subtract(now, { minutes: 5 }),
      completedAt: DateTime.subtract(now, { minutes: 4 }),
      checkpointId: null,
      contextHandoffId: null,
    } as OrchestrationV2Run;
    const errorItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:err"),
      threadId,
      runId: failedRun.id,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "failed",
      type: "error",
      title: "Rate limit",
      failure: {
        class: "usage_limit",
        code: "rate_limit",
        message: "Usage limit reached",
        retryable: true,
        resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 15 })),
      },
      startedAt: now,
      completedAt: now,
      updatedAt: now,
    };
    assert.isTrue(
      usageLimitHoldsQueue(
        { runs: [failedRun], turnItems: [errorItem], providerSessions: [] },
        instanceId,
        now,
      ),
    );
  });

  it("builds thread title regeneration effects", () => {
    const titleEffect = pendingThreadTitleGenerationEffect(commandId, threadId, {
      type: "regenerate",
    });
    assert.equal(titleEffect.request.type, "thread-title.generate");
  });

  it.effect("handles thread visit, provider session detach, create, and project adopt-folder", () =>
    Effect.gen(function* () {
      const sessionId = ProviderSessionId.make("session:1");
      const session: OrchestrationV2ProviderSession = {
        id: sessionId,
        driver,
        providerInstanceId: instanceId,
        cwd: "/tmp/worktree",
        model: null,
        capabilities: {} as never,
        extensionStatuses: [],
        status: "ready",
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      const projectionStore = {
        findThread: (id: ThreadId) => Effect.succeed(id === threadId ? baseThread : null),
        getThread: () => Effect.succeed(baseThread),
        getThreadRecords: () =>
          Effect.succeed({
            thread: baseThread,
            runs: [],
            runtimeRequests: [],
            providerSessions: [session],
          }),
      } as never;
      const projects = {
        get: (id: ProjectId) =>
          Effect.succeed(
            id === projectId || id === otherProjectId
              ? Option.some({
                  id,
                  workspaceRoot: id === otherProjectId ? "/tmp/worktree" : "/tmp/other-root",
                  deletedAt: null,
                })
              : Option.none(),
          ),
      } as never;

      const idAllocator = makeIdAllocator();
      const metadata = makeThreadMetadataCommands({
        projectionStore,
        idAllocator,
        providerAdapters: {} as never,
        providerSessions: {} as never,
        providerSwitchService: {} as never,
      });
      const dispatchThreadAvailabilityMutation = makeThreadOrganizationCommands({
        projectionStore,
        idAllocator,
        dispatchRuntimeRequestRespond: () => Effect.void,
        dispatchQueuedRunCancel: () => Effect.void,
        closePendingLinkRequests: () => Effect.void,
      });
      const lifecycle = makeThreadLifecycleCommands({
        projectionStore,
        projects,
        idAllocator,
        dispatchThreadAvailabilityMutation,
        dispatchThreadMetadataMutation: metadata.dispatchThreadMetadataMutation,
        closePendingLinkRequests: () => Effect.void,
        disposeAllDelegatedCompletionCohorts: () => Effect.void,
      });

      const events = yield* Ref.make<Array<OrchestrationV2DomainEvent>>([]);
      const effects = yield* Ref.make<Array<PendingOrchestrationEffectV2>>([]);

      const duplicateCreate = yield* Effect.exit(
        lifecycle.dispatchThreadCreate(
          {
            type: "thread.create",
            commandId,
            threadId,
            projectId,
            title: "Dup",
            modelSelection: { instanceId, model: "gpt-5" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          },
          events,
        ),
      );
      assert.isTrue(Exit.isFailure(duplicateCreate));

      const writeOrganization = makeThreadOrganizationWrites({
        projectionStore,
        idAllocator,
        threadDispatch: { withLock: (_id, effect) => effect },
        commit: (_command, plan) =>
          plan.pipe(
            Effect.tap(({ events: planned }) =>
              Ref.update(events, (current) => [...current, ...planned]),
            ),
            Effect.as({ sequence: 0, storedEvents: [] }),
          ),
      });
      yield* writeOrganization({
        type: "thread.visit",
        commandId,
        threadId,
        visitedAt: DateTime.formatIso(now),
        opened: true,
      });
      yield* metadata.dispatchProviderSessionDetach(
        {
          type: "provider-session.detach",
          commandId,
          threadId,
          providerSessionId: sessionId,
          reason: "Manual detach",
        },
        events,
        effects,
      );
      yield* lifecycle.dispatchThreadProjectAdoptFolder(
        {
          type: "thread.project.adopt-folder",
          commandId,
          threadId,
          projectId: otherProjectId,
        },
        events,
      );

      const emitted = yield* Ref.get(events);
      assert.deepEqual(
        emitted.map((event) => event.type),
        ["thread.visit-recorded", "provider-session.detached", "thread.metadata-updated"],
      );
      const adopted = emitted[2]!;
      if (adopted.type === "thread.metadata-updated") {
        assert.equal(adopted.payload.projectId, otherProjectId);
        assert.isNull(adopted.payload.worktreePath);
      }
      const queuedEffects = yield* Ref.get(effects);
      assert.equal(queuedEffects.length, 1);
      assert.equal(queuedEffects[0]?.request.type, "provider-session.detach");
    }),
  );
});
