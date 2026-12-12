import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  RunAttemptId,
  ThreadId,
  BindingId,
  ConversationId,
  RequestId,
} from "@exodus/contracts/protocol/identity";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import {
  ForkClearQueueCommand,
  ForkResumeQueueCommand,
  ForkStopRunCommand,
} from "@exodus/contracts/conversation";
import type { ProviderRuntimeEntry } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { dispatchForkControl } from "../../../src/conversation/fork/forkControl.ts";
import {
  insertForkConversationAndBindingInTx,
  insertForkRowAndBuildChangesInTx,
} from "../../../src/conversation/fork/forkStore.ts";
import { OrchestratorDispatchError } from "../../../src/execution/engine/commands/router/errors.ts";
import { OrchestratorV2 } from "../../../src/execution/engine/commands/router/Orchestrator.ts";
import * as NativeReceipts from "../../../src/execution/engine/journal/CommandReceiptStore.ts";
import { layerFromAdapters } from "../../../src/execution/engine/sessions/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../../../src/execution/engine/threads/ThreadManagementService.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { layerWithRegistry } from "../../testkit/provider/ProviderReplayHarness.ts";
import { PiProviderCapabilitiesV2 } from "../../testkit/execution/testProviderCapabilities.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import * as Fixture from "../../access/session/Authorization.testkit.ts";

const threadId = ThreadId.make("thread:fork-control");
const bindingId = BindingId.make("binding:fork-control");
const forkConversationId = ConversationId.make("conversation:fork-control");
const instanceId = ProviderInstanceId.make("pi");
const modelSelection = { instanceId, model: "fixture/model" };
const database = Sqlite.layerMemory;
const native = layerWithRegistry(
  { name: "fork-controls" },
  layerFromAdapters([
    {
      instanceId,
      driver: PI_DRIVER_KIND,
      getCapabilities: () => Effect.succeed(PiProviderCapabilitiesV2),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
      openSession: () => Effect.die("Fork control attempted to open a provider session"),
    } as ProviderRuntimeEntry,
  ]),
  { databaseLayer: database, runEffectWorker: false },
);
const layer = Layer.mergeAll(
  admissionLayer,
  native,
  ThreadManagement.layer.pipe(
    Layer.provide(Layer.mergeAll(native, NativeReceipts.layer, ServerSettings.layerTest())),
  ),
).pipe(Layer.provideMerge(database), Layer.provideMerge(NodeServices.layer));

const seedFork = Effect.fn("ForkControlTest.seedFork")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* OrchestratorV2;
  yield* Fixture.seedMainBot();
  const now = "2026-11-26T00:00:00.000Z";
  const fork = {
    forkConversationId,
    botId: Fixture.botId,
    originConversationId: Fixture.mainCaller.conversationId,
    originBindingId: Fixture.mainCaller.bindingId,
    originThreadId: Fixture.threadId,
    originCutRunId: null,
    originTurnItemId: null,
    originDisplayOrder: null,
    mode: "summary_continuation",
    projectId: Fixture.projectA,
    bindingId,
    cwd: "/workspace",
    threadId,
    modelOverride: null,
    handoffId: null,
    title: "Fork control test",
    status: "active",
    failureReason: null,
    now,
  } as const;
  yield* sql.withTransaction(
    insertForkConversationAndBindingInTx(sql, fork).pipe(
      Effect.andThen(insertForkRowAndBuildChangesInTx(sql, fork)),
    ),
  );
  yield* Fixture.grantProject("fork-project-grant");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("fork-thread-create"),
    threadId,
    title: fork.title,
    projectId: Fixture.projectA,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return { sql, admission, threads, orchestrator };
});

const send = Effect.fn("ForkControlTest.send")(function* (
  orchestrator: OrchestratorV2["Service"],
  text: string,
  type: "start_immediately" | "queue_after_active",
) {
  const fullProjectionReads = yield* ThreadManagement.ThreadManagementService;
  const messageId = MessageId.make(text);
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(text),
    threadId,
    messageId,
    text,
    dispatchMode: { type },
    attachments: [],
    modelSelection,
    createdBy: "user",
    creationSource: "web",
  });
  const { runs } = yield* fullProjectionReads.getThreadProjection(threadId);
  const run = runs.find((candidate) => candidate.userMessageId === messageId);
  if (run === undefined || run.activeAttemptId === null) {
    return yield* Effect.die("Native dispatch did not create a run with an attempt");
  }
  return { runId: run.id, expectedVersion: run.activeAttemptId };
});

const stopEnvelope = (request: string, run: Effect.Success<ReturnType<typeof send>>) =>
  ({
    requestId: RequestId.make(request),
    command: ForkStopRunCommand,
    payload: { forkConversationId, ...run },
  }) as const;

const queueEnvelope = <K extends typeof ForkResumeQueueCommand | typeof ForkClearQueueCommand>(
  command: K,
  request: string,
  expectedPauseVersion: number,
) =>
  ({
    requestId: RequestId.make(request),
    command,
    payload: { forkConversationId, expectedPauseVersion },
  }) as const;

const target = { forkConversationId, botId: Fixture.botId, bindingId, threadId };

it.effect("stops only the expected Fork attempt and replays the accepted receipt", () =>
  Effect.gen(function* () {
    const deps = yield* seedFork();
    const active = yield* send(deps.orchestrator, "active-run", "start_immediately");
    const envelope = stopEnvelope("stop-attempt", active);
    const unavailable = yield* dispatchForkControl({ ...deps, threads: undefined }, envelope).pipe(
      Effect.flip,
    );
    expect(unavailable).toEqual({ _tag: "configuration_unavailable" });
    const wrongAttempt = {
      ...active,
      expectedVersion: RunAttemptId.make("another-attempt"),
    };
    const rejected = yield* dispatchForkControl(deps, stopEnvelope("stale-attempt", wrongAttempt));
    expect(rejected.outcome).toMatchObject({ kind: "error", error: { _tag: "version_conflict" } });
    yield* deps.sql`UPDATE exodus_bots SET lifecycle = 'archived' WHERE bot_id = ${Fixture.botId}`;
    const accepted = yield* dispatchForkControl(deps, envelope);
    expect(accepted.outcome).toEqual({
      kind: "success",
      value: { ...target, runId: active.runId },
    });
    expect((yield* deps.threads.getThreadProjection(threadId)).thread.queuePause).toMatchObject({
      version: 1,
      hold: { runId: active.runId, reason: "user_stop" },
    });
    expect(yield* dispatchForkControl(deps, envelope)).toEqual(accepted);
  }).pipe(Effect.provide(layer)),
);

it.effect.each([
  { command: ForkResumeQueueCommand, resultKey: "resumedRunIds" },
  { command: ForkClearQueueCommand, resultKey: "cancelledRunIds" },
] as const)("uses the native receipt to settle $command", ({ command, resultKey }) =>
  Effect.gen(function* () {
    const deps = yield* seedFork();
    const active = yield* send(deps.orchestrator, "active-run", "start_immediately");
    const queued = yield* send(deps.orchestrator, "queued-run", "queue_after_active");
    const noHold = yield* dispatchForkControl(deps, queueEnvelope(command, "no-hold", 1));
    expect(noHold.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
    yield* dispatchForkControl(deps, stopEnvelope("hold-queue", active));
    const stale = yield* dispatchForkControl(deps, queueEnvelope(command, "stale-pause", 2));
    expect(stale.outcome).toEqual({
      kind: "error",
      error: { _tag: "version_conflict", expectedVersion: 2, actualVersion: 1 },
    });
    const envelope = queueEnvelope(command, "control-queue", 1);
    const accepted = yield* dispatchForkControl(deps, envelope);
    expect(accepted.outcome).toEqual({
      kind: "success",
      value: { ...target, pauseVersion: 2, [resultKey]: [queued.runId] },
    });
    yield* Fixture.revokeProject("fork-project-revoke");
    const revoked = yield* dispatchForkControl(
      deps,
      queueEnvelope(command, "revoked-grant", 2),
    ).pipe(Effect.flip);
    expect(revoked).toEqual({ _tag: "permission_denied" });
    expect(yield* dispatchForkControl(deps, envelope)).toEqual(accepted);
  }).pipe(Effect.provide(layer)),
);

it.effect("recovers an unsettled Fork queue reservation with the same native command id", () =>
  Effect.gen(function* () {
    const deps = yield* seedFork();
    const active = yield* send(deps.orchestrator, "active-run", "start_immediately");
    yield* send(deps.orchestrator, "queued-run", "queue_after_active");
    yield* dispatchForkControl(deps, stopEnvelope("hold-queue", active));
    const envelope = queueEnvelope(ForkResumeQueueCommand, "recover-queue", 1);
    const nativeIds: CommandId[] = [];
    const threads = {
      getThreadProjection: deps.threads.getThreadProjection,
      dispatchBindingControl: Effect.fn("ForkControlTest.dispatchWithLostResponse")(function* (
        command: Parameters<typeof deps.threads.dispatchBindingControl>[0],
      ) {
        nativeIds.push(command.commandId);
        if (nativeIds.length === 1) {
          return yield* new OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Native transport failed before producing a receipt",
          });
        }
        return yield* deps.threads.dispatchBindingControl(command);
      }),
    };
    const pending = yield* dispatchForkControl({ ...deps, threads }, envelope);
    expect(pending.outcome).toEqual({
      kind: "error",
      error: { _tag: "unknown_outcome", requestId: envelope.requestId },
    });
    const conflict = yield* dispatchForkControl(
      { ...deps, threads },
      queueEnvelope(ForkResumeQueueCommand, envelope.requestId, 2),
    ).pipe(Effect.flip);
    expect(conflict).toEqual({ _tag: "request_conflict", requestId: envelope.requestId });
    const recovered = yield* dispatchForkControl({ ...deps, threads }, envelope);
    expect(recovered.outcome.kind).toBe("success");
    expect(recovered.receiptId).toBe(pending.receiptId);
    expect(yield* dispatchForkControl({ ...deps, threads }, envelope)).toEqual(recovered);
    expect(nativeIds).toHaveLength(2);
    expect(nativeIds[0]).toBe(nativeIds[1]);
  }).pipe(Effect.provide(layer)),
);
