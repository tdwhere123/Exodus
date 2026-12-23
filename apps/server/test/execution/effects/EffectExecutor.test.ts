import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ExodusTurnPrepareError } from "../../../src/execution/context/turnContext.ts";
import * as EffectOutbox from "../../../src/execution/outbox/EffectOutbox.ts";
import * as EffectExecutor from "../../../src/execution/effects/EffectExecutor.ts";
import { OrchestratorCommandRejectedError } from "../../../src/execution/kernel/commandErrors.ts";
import { QueueRecoveryWrites } from "../../../src/execution/kernel/writeAuthority.ts";
import { DelegationRecovery } from "../../../src/execution/recovery/DelegationRecovery.ts";
import * as CheckpointRollbackService from "../../../src/execution/checkpoints/CheckpointRollbackService.ts";
import * as ProjectionStore from "../../../src/execution/projection/ProjectionStore.ts";
import { BindingSend } from "../../../src/execution/commands/dispatch/bindingSend.ts";
import * as ResourceCleanupService from "../../../src/execution/reactions/ResourceCleanupService.ts";
import * as ThreadTitleRegenerationService from "../../../src/execution/reactions/ThreadTitleRegenerationService.ts";
import * as ProviderTurnControlService from "../../../src/execution/runs/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../../../src/execution/runs/ProviderTurnStartService.ts";
import * as RunFinalizationService from "../../../src/execution/runs/RunFinalizationService.ts";
import * as RuntimeRequestService from "../../../src/execution/runs/RuntimeRequestService.ts";
import * as ProviderSessionManager from "../../../src/execution/sessions/ProviderSessionManager.ts";
import * as ThreadManagementService from "../../../src/execution/threads/ThreadManagementService.ts";
import {
  ProviderAdapterOpenSessionError,
  ProviderAdapterTurnStartError,
  ProviderResumeUnsupportedError,
} from "../../../src/execution/policy/runtime/providerRuntimeErrors.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";

const threadId = ThreadId.make("thread:effect-executor");
const runId = RunId.make("run:effect-executor");
const providerThreadId = ProviderThreadId.make("provider-thread:effect-executor");
const providerSessionId = ProviderSessionId.make("provider-session:effect-executor");
const driver = ProviderDriverKind.make("pi");

function startEffect(now: DateTime.Utc): EffectOutbox.ExecutionEffect {
  const timestamp = DateTime.formatIso(now);
  return {
    id: "effect:provider-turn-start",
    commandId: CommandId.make("command:provider-turn-start"),
    threadId,
    request: { type: "provider-turn.start", runId },
    status: "running",
    attemptCount: 1,
    availableAt: timestamp,
    leaseOwner: "test-worker",
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
    lastError: null,
    outcomeCode: null,
  };
}

function layerExecutorFor(startFailure: ProviderTurnStartService.ProviderTurnStartError) {
  return EffectExecutor.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          ProviderTurnStartService.ProviderTurnStartServiceV2,
          ProviderTurnStartService.ProviderTurnStartServiceV2.of({
            start: () => Effect.fail(startFailure),
            failStartingRun: () => Effect.void,
          }),
        ),
        Layer.mock(ProviderTurnControlService.ProviderTurnControlServiceV2)({}),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({}),
        Layer.mock(RunFinalizationService.RunFinalizationService)({}),
        Layer.mock(CheckpointRollbackService.CheckpointRollbackServiceV2)({}),
        Layer.mock(RuntimeRequestService.RuntimeRequestServiceV2)({}),
        Layer.mock(ThreadTitleRegenerationService.ThreadTitleRegenerationService)({}),
        Layer.mock(ResourceCleanupService.ResourceCleanupService)({}),
        Layer.mock(QueueRecoveryWrites)({}),
        Layer.mock(DelegationRecovery)({}),
        Layer.succeed(BindingSend, () => Effect.die("Unexpected binding send.")),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          findThread: () => Effect.succeed(null),
        }),
        ServerSettings.layerTest(),
      ),
    ),
  );
}

const executeStart = (startFailure: ProviderTurnStartService.ProviderTurnStartError) =>
  Effect.gen(function* () {
    const executor = yield* EffectExecutor.OrchestrationEffectExecutorV2;
    const exit = yield* executor
      .execute(startEffect(yield* DateTime.now), { willRetry: true })
      .pipe(Effect.exit);
    assert.isTrue(Exit.isFailure(exit));
    if (!Exit.isFailure(exit)) return undefined;
    return Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  }).pipe(Effect.provide(layerExecutorFor(startFailure)));

it.effect(
  "denies a provider-turn.start whose cause chain is a pre-send ExodusTurnPrepareError",
  () =>
    Effect.gen(function* () {
      const failure = yield* executeStart(
        new ProviderTurnStartService.ProviderTurnStartError({
          runId,
          cause: new ProviderAdapterTurnStartError({
            driver,
            threadId,
            providerThreadId,
            runId,
            cause: new ExodusTurnPrepareError({ reason: "source_scope_denied" }),
          }),
        }),
      );
      assert.equal(failure?.failureClass, "denied");
    }),
);

it.effect("denies a provider-turn.start whose cause chain is an unsupported native resume", () =>
  Effect.gen(function* () {
    const failure = yield* executeStart(
      new ProviderTurnStartService.ProviderTurnStartError({
        runId,
        cause: new ProviderAdapterTurnStartError({
          driver,
          threadId,
          providerThreadId,
          runId,
          cause: new ProviderResumeUnsupportedError({
            driver,
            providerThreadId,
          }),
        }),
      }),
    );
    assert.equal(failure?.failureClass, "denied");
  }),
);

it.effect("denies a provider-turn.start whose cause chain is an orchestrator rejection", () =>
  Effect.gen(function* () {
    const failure = yield* executeStart(
      new ProviderTurnStartService.ProviderTurnStartError({
        runId,
        cause: new OrchestratorCommandRejectedError({
          commandId: CommandId.make("command:provider-turn-start"),
          commandType: "provider-turn.start",
        }),
      }),
    );
    assert.equal(failure?.failureClass, "denied");
  }),
);

it.effect("keeps a transient provider-turn.start session-open failure retryable", () =>
  Effect.gen(function* () {
    const failure = yield* executeStart(
      new ProviderTurnStartService.ProviderTurnStartError({
        runId,
        cause: new ProviderAdapterOpenSessionError({
          driver,
          providerSessionId,
          cause: "provider session is not ready",
        }),
      }),
    );
    assert.equal(failure?.failureClass, "retryable");
  }),
);

it.effect("keeps a provider adapter turn-start failure retryable", () =>
  Effect.gen(function* () {
    const failure = yield* executeStart(
      new ProviderTurnStartService.ProviderTurnStartError({
        runId,
        cause: new ProviderAdapterTurnStartError({
          driver,
          threadId,
          providerThreadId,
          runId,
          cause: "provider start is temporarily unavailable",
        }),
      }),
    );
    assert.equal(failure?.failureClass, "retryable");
  }),
);
