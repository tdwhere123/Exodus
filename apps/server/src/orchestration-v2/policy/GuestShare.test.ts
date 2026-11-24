import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  GuestMessageId,
  GuestShareId,
  MessageId,
  ProjectId,
  type OrchestrationV2ServerCommand,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ThreadGuestMessage,
} from "@t3tools/contracts";
import { CodexProviderCapabilitiesV2 } from "../testkit/testProviderCapabilities.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";

import * as EffectOutbox from "../journal/EffectOutbox.ts";
import * as EffectWorker from "../effects/EffectWorker.ts";
import * as Orchestrator from "../commands/Orchestrator.ts";
import * as ProjectionStore from "../projection/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../sessions/ProviderAdapterRegistry.ts";
import * as ResourceCleanupService from "../reactions/ResourceCleanupService.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";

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

it.effect.each(["thread.guest-share.close", "thread.guest-share.open", "thread.archive"] as const)(
  "%s commits cleanup of only historical pending guest attachments",
  (type) =>
    Effect.gen(function* () {
      const orchestrator = yield* setup;
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const thread = yield* projection.getThread(threadId);
      const share = thread.guestShare!;
      const messages = (["pending", "sent", "dismissed"] as const).map(
        (status): ThreadGuestMessage => ({
          id: GuestMessageId.make(`historical-${status}`),
          status,
          text: `Historical ${status} submission`,
          submittedAt: DateTime.formatIso(now),
          attachments: [
            {
              type: "file",
              id: `${status}-file`,
              name: "notes.txt",
              mimeType: "text/plain",
              sizeBytes: 5,
            },
          ],
        }),
      );
      const historicalShare = { ...share, messages };
      yield* projection.apply({
        id: EventId.make("historical-guest-share"),
        type: "thread.guest-share-updated",
        threadId,
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: { ...thread, guestShare: historicalShare },
      });
      const commandId = CommandId.make("release-guest-attachments");
      const replacementId = GuestShareId.make("share:two");
      const command =
        type === "thread.guest-share.open"
          ? {
              type,
              commandId,
              threadId,
              shareId: replacementId,
              host: share.host,
              expiresAt: share.expiresAt,
            }
          : { type, commandId, threadId };

      yield* sql`
      CREATE TEMP TRIGGER reject_attachment_cleanup
      BEFORE INSERT ON orchestration_v2_effect_outbox
      WHEN NEW.effect_type = 'attachment.cleanup'
      BEGIN
        SELECT RAISE(ABORT, 'Attachment cleanup outbox unavailable');
      END
    `;
      yield* Effect.flip(orchestrator.dispatch(command));
      assert.deepEqual((yield* projection.getThread(threadId)).guestShare, historicalShare);
      assert.deepEqual(yield* outbox.listByCommandId(commandId), []);

      yield* sql`DROP TRIGGER reject_attachment_cleanup`;
      yield* orchestrator.dispatch(command);
      const updated = yield* projection.getThread(threadId);
      assert.equal(
        updated.guestShare?.id ?? null,
        type === "thread.guest-share.open" ? replacementId : null,
      );
      assert.deepEqual(
        (yield* outbox.listByCommandId(commandId))
          .map((effect) => effect.request)
          .filter((request) => request.type === "attachment.cleanup"),
        [{ type: "attachment.cleanup", attachmentIds: ["pending-file"], skipReferenced: true }],
      );
    }).pipe(Effect.provide(layerTest)),
);

it.effect.each(["thread.guest-share.close", "thread.guest-share.open", "thread.archive"] as const)(
  "%s cleanup preserves files still referenced by a thread message while removing guest-only pending files",
  (type) => {
    const cleaned: Array<string> = [];
    const layerWithCleanupRecorder = layerTest.pipe(
      Layer.provide(
        Layer.succeed(ResourceCleanupService.ResourceCleanupService, {
          cleanupScheduledTasks: () => Effect.void,
          cleanupTerminals: () => Effect.void,
          cleanupPreviews: () => Effect.void,
          cleanupDevices: () => Effect.void,
          cleanupAttachments: (attachmentIds) =>
            Effect.sync(() => {
              cleaned.push(...attachmentIds);
            }),
        }),
      ),
    );
    return Effect.gen(function* () {
      const orchestrator = yield* setup;
      const projection = yield* ProjectionStore.ProjectionStoreV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const now = yield* DateTime.now;
      const sharedAttachment = {
        type: "file" as const,
        id: "shared-file",
        name: "shared.txt",
        mimeType: "text/plain",
        sizeBytes: 6,
      };
      const guestOnlyAttachment = {
        type: "file" as const,
        id: "guest-only-file",
        name: "guest-only.txt",
        mimeType: "text/plain",
        sizeBytes: 10,
      };
      yield* projection.apply({
        id: EventId.make("owner-message-with-shared-file"),
        type: "message.updated",
        threadId,
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: {
          id: MessageId.make("owner-msg-shared"),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          text: "Keep this attachment",
          attachments: [sharedAttachment],
          streaming: false,
          createdBy: "user",
          creationSource: "web",
          createdAt: now,
          updatedAt: now,
        },
      });
      const thread = yield* projection.getThread(threadId);
      const share = thread.guestShare!;
      yield* projection.apply({
        id: EventId.make("historical-guest-share-shared-file"),
        type: "thread.guest-share-updated",
        threadId,
        providerInstanceId: instanceId,
        occurredAt: now,
        payload: {
          ...thread,
          guestShare: {
            ...share,
            messages: [
              {
                id: GuestMessageId.make("historical-pending-shared"),
                status: "pending",
                text: "Historical pending with shared and guest-only files",
                submittedAt: DateTime.formatIso(now),
                attachments: [sharedAttachment, guestOnlyAttachment],
              },
            ],
          },
        },
      });
      const commandId = CommandId.make("drain-guest-attachment-cleanup");
      const command =
        type === "thread.guest-share.open"
          ? {
              type,
              commandId,
              threadId,
              shareId: GuestShareId.make("share:replacement"),
              host: share.host,
              expiresAt: share.expiresAt,
            }
          : { type, commandId, threadId };
      yield* orchestrator.dispatch(command);
      yield* worker.drain();
      assert.deepEqual(cleaned, ["guest-only-file"]);
    }).pipe(Effect.provide(layerWithCleanupRecorder));
  },
);
