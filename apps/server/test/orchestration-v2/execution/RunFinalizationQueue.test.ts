import { assert, it } from "@effect/vitest";
import { CheckpointScopeId, CommandId, RunId, ThreadId } from "@exodus/contracts/protocol/identity";
import { GitCommandError } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as SqlitePersistence from "../../../src/persistence/Sqlite.ts";
import * as ProjectEnrichment from "../../../src/project/ProjectEnrichmentService.ts";
import * as ProjectService from "../../../src/project/ProjectService.ts";
import * as PullRequestService from "../../../src/pullRequest/PullRequestService.ts";
import * as ServerSettings from "../../../src/settings/serverSettings.ts";
import * as VcsStatusBroadcaster from "../../../src/vcs/VcsStatusBroadcaster.ts";
import * as WorkspaceEntries from "../../../src/workspace/WorkspaceEntries.ts";
import * as CheckpointCapture from "../../../src/orchestration-v2/checkpoints/CheckpointCaptureService.ts";
import * as CheckpointRollback from "../../../src/orchestration-v2/checkpoints/CheckpointRollbackService.ts";
import * as EffectOutbox from "../../../src/orchestration-v2/journal/EffectOutbox.ts";
import * as EffectWorker from "../../../src/orchestration-v2/effects/EffectWorker.ts";
import * as Orchestrator from "../../../src/orchestration-v2/commands/Orchestrator.ts";
import * as ProjectionStore from "../../../src/orchestration-v2/projection/ProjectionStore.ts";
import * as ProviderSessions from "../../../src/orchestration-v2/sessions/ProviderSessionManager.ts";
import * as ProviderTurnControl from "../../../src/orchestration-v2/execution/ProviderTurnControlService.ts";
import * as ProviderTurnStart from "../../../src/orchestration-v2/execution/ProviderTurnStartService.ts";
import * as RunFinalization from "../../../src/orchestration-v2/execution/RunFinalizationService.ts";
import * as RuntimeRequests from "../../../src/orchestration-v2/execution/RuntimeRequestService.ts";
import * as ThreadManagement from "../../../src/orchestration-v2/threads/ThreadManagementService.ts";
import * as ThreadTitles from "../../../src/orchestration-v2/reactions/ThreadTitleRegenerationService.ts";

it.effect.each([
  ["starts the next turn after a post-capture Git status failure", false],
  ["keeps the next turn queued when checkpoint capture fails", true],
] as const)("%s", ([, captureFails]) => {
  const threadId = ThreadId.make("thread:finalization-queue");
  const runId = RunId.make("run:finalization-queue");
  const scopeId = CheckpointScopeId.make("scope:finalization-queue");
  const calls: string[] = [];
  const checkpointFailure = new CheckpointCapture.CheckpointCaptureExecutionError({
    threadId,
    runId,
    scopeId,
    cause: "checkpoint storage unavailable",
  });
  const projections = Layer.mock(ProjectionStore.ProjectionStoreV2)({
    getCheckpointContext: () =>
      Effect.succeed({
        runs: [],
        checkpointScopes: [{ id: scopeId, runId, kind: "root_run" as const, cwd: "/repo" }],
        checkpoints: [],
      }),
    getThreadShell: () => Effect.succeed(null),
  });
  const observer = RunFinalization.layerObserver.pipe(
    Layer.provide(
      Layer.mergeAll(
        projections,
        Layer.mock(ProjectService.ProjectService)({}),
        Layer.mock(ProjectEnrichment.ProjectEnrichmentService)({}),
        Layer.mock(WorkspaceEntries.WorkspaceEntries)({ refresh: () => Effect.void }),
        Layer.mock(PullRequestService.PullRequestService)({ refreshAfterTurn: () => Effect.void }),
        Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          refreshLocalStatus: () =>
            Effect.gen(function* () {
              calls.push("refresh");
              return yield* new GitCommandError({
                operation: "statusDetailsLocal",
                command: "git",
                cwd: "/repo",
                detail: "VCS process timed out after 30000ms",
              });
            }),
        }),
      ),
    ),
  );
  const finalization = RunFinalization.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        projections,
        observer,
        Layer.mock(CheckpointCapture.CheckpointCaptureServiceV2)({
          execute: () =>
            Effect.gen(function* () {
              calls.push("capture");
              if (captureFails) return yield* checkpointFailure;
            }),
        }),
      ),
    ),
  );
  const executor = EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        finalization,
        Layer.mock(Orchestrator.OrchestratorV2)({}),
        Layer.mock(ProviderSessions.ProviderSessionManagerV2)({}),
        Layer.mock(ProviderTurnControl.ProviderTurnControlServiceV2)({}),
        Layer.mock(CheckpointRollback.CheckpointRollbackServiceV2)({}),
        Layer.mock(RuntimeRequests.RuntimeRequestServiceV2)({}),
        Layer.mock(ThreadTitles.ThreadTitleRegenerationService)({}),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          recoverDelegatedTask: () => Effect.void,
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
        ServerSettings.layerTest(),
        Layer.mock(ProviderTurnStart.ProviderTurnStartServiceV2)({
          start: () => Effect.sync(() => calls.push("start")).pipe(Effect.asVoid),
        }),
      ),
    ),
  );
  const outbox = EffectOutbox.layer.pipe(Layer.provide(SqlitePersistence.layerMemory));
  const worker = EffectWorker.layer.pipe(Layer.provideMerge(Layer.merge(executor, outbox)));

  return Effect.gen(function* () {
    const queue = yield* EffectOutbox.EffectOutboxV2;
    const effectWorker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* queue.enqueue([
      {
        id: "effect:finalization-queue:capture",
        commandId: CommandId.make("command:finalization-queue:capture"),
        threadId,
        request: { type: "checkpoint.capture", runId, scopeId },
      },
      {
        id: "effect:finalization-queue:start",
        commandId: CommandId.make("command:finalization-queue:start"),
        threadId,
        request: { type: "provider-turn.start", runId: RunId.make("run:next") },
      },
    ]);

    assert.equal(yield* effectWorker.drain(2), captureFails ? 1 : 2);
    const captured = Option.getOrThrow(yield* queue.get("effect:finalization-queue:capture"));
    const started = Option.getOrThrow(yield* queue.get("effect:finalization-queue:start"));
    assert.equal(captured.status, captureFails ? "pending" : "succeeded");
    assert.equal(captured.attemptCount, 1);
    assert.equal(started.status, captureFails ? "pending" : "succeeded");
    assert.equal(started.attemptCount, captureFails ? 0 : 1);
    assert.deepEqual(calls, captureFails ? ["capture"] : ["capture", "refresh", "start"]);
    if (captureFails) assert.include(captured.lastError ?? "", "checkpoint storage unavailable");
    else assert.equal(captured.lastError, null);
  }).pipe(Effect.provide(Layer.fresh(worker)));
});
