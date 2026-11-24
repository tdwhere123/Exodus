import { assert, it } from "@effect/vitest";
import {
  CommandId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  ProjectId,
  type OrchestrationV2ServerCommand,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { CodexProviderCapabilitiesV2 } from "./testkit/testProviderCapabilities.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../persistence/Sqlite.ts";

import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for guest shares"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "guest-share" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const threadId = ThreadId.make("thread:guest-share");
const shareId = GuestShareId.make("share:one");
const guestMessageId = GuestMessageId.make("guest-message:one");

const setup = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-guest-share"),
    threadId,
    projectId: ProjectId.make("project:guest-share"),
    title: "Review me",
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "thread.guest-share.open",
    commandId: CommandId.make("open-guest-share"),
    threadId,
    shareId,
    host: "env.t3.test",
    expiresAt: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 24 })),
  });
  return orchestrator;
});

it.effect("rejects guest writes before changing a settled thread or scheduling work", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    const outbox = yield* EffectOutbox.EffectOutboxV2;
    yield* orchestrator.dispatch({
      type: "thread.guest-share.redeem",
      commandId: CommandId.make("redeem"),
      threadId,
      shareId,
      guestName: "Sam",
    });
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle"),
      threadId,
    });
    const before = yield* orchestrator.getThreadSnapshotWindow(threadId, { rowLimit: 10 });
    assert.equal(before.projection.thread.settledOverride, "settled");
    assert.equal(before.projection.thread.guestShare?.guestName, "Sam");

    const message = {
      type: "message.dispatch",
      commandId: CommandId.make("send-guest-message"),
      threadId,
      messageId: MessageId.make("guest-send"),
      text: "Look at this",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    } as const;
    const commands = [
      {
        type: "thread.guest-message.submit",
        commandId: CommandId.make("submit-guest-message"),
        threadId,
        shareId,
        guestMessageId,
        text: "Look at this",
      },
      {
        type: "thread.guest-message.dismiss",
        commandId: CommandId.make("dismiss-guest-message"),
        threadId,
        guestMessageId,
      },
      { ...message, guestMessageId },
      {
        ...message,
        commandId: CommandId.make("forge-guest-attribution"),
        context: {
          version: 1,
          records: [],
          guest: { guestMessageId, name: "Sam", text: "Look at this", shareId },
        },
      },
    ] satisfies ReadonlyArray<OrchestrationV2ServerCommand>;

    for (const command of commands) {
      const error = yield* Effect.flip(orchestrator.dispatch(command));
      assert.instanceOf(error, Orchestrator.OrchestratorCommandRejectedError);
      assert.equal(error.cause, "Guest shares are read-only.");
      assert.deepEqual(yield* outbox.listByCommandId(command.commandId), []);
    }
    assert.deepEqual(
      yield* orchestrator.getThreadSnapshotWindow(threadId, { rowLimit: 10 }),
      before,
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("ends a read-only link when the owner archives the thread", () =>
  Effect.gen(function* () {
    const orchestrator = yield* setup;
    yield* orchestrator.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive-guest-share"),
      threadId,
    });
    assert.isNull((yield* orchestrator.getThreadRecords(threadId, [])).thread.guestShare);
    const error = yield* Effect.flip(
      orchestrator.dispatch({
        type: "thread.guest-share.redeem",
        commandId: CommandId.make("redeem-archived-share"),
        threadId,
        shareId,
        guestName: "Sam",
      }),
    );
    assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
    assert.equal(error.cause, "This guest link is no longer active.");
  }).pipe(Effect.provide(layerTest)),
);
