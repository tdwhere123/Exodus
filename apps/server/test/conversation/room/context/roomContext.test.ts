import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId as NativeMessageId,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  BindingId,
  BotId,
  DeliveryId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { MessageId } from "@exodus/contracts/conversation";
import { ToolId } from "@exodus/contracts/execution";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";
import * as EventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { layerSourceAuthorizationWithFolders } from "../../../access/session/Authorization.testkit.ts";
import * as ContextAssembler from "../../../../src/execution/context/ContextAssembler.ts";
import { persona } from "../../../execution/context/ContextAssembler.testkit.ts";
import * as RoomCrudService from "../../../../src/conversation/room/crud/roomCrudService.ts";
import {
  beginRoomReply,
  commitRoomReply,
} from "../../../../src/conversation/room/timeline/roomReplyPublisher.ts";
import {
  RoomContextProvider,
  mergeRoomRefs,
} from "../../../../src/conversation/room/context/roomContextProvider.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const BOT_MAIN = BotId.make("bot-room-ctx-main");
const BOT_ALPHA = BotId.make("bot-room-ctx-alpha");
const BOT_BETA = BotId.make("bot-room-ctx-beta");
const BOT_OUTSIDER = BotId.make("bot-room-ctx-outsider");
const ONE = PositiveInt.make(1);

const noScratchFolders = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
  namedProjectsRoot: "/fixture",
});

const authLayer = layerSourceAuthorizationWithFolders(noScratchFolders);

const testLayer = Layer.mergeAll(
  RoomContextProvider.layer.pipe(Layer.provide(authLayer)),
  RoomCrudService.layer.pipe(Layer.provide(EventStore.layer)),
  EventStore.layer,
  authLayer,
  ContextAssembler.layer.pipe(
    Layer.provide(authLayer),
    Layer.provide(
      Layer.succeed(ContextAssembler.PersonaContextLoader, {
        load: () => Effect.succeed(persona),
      }),
    ),
    Layer.provide(SecureRandom.layerWebCrypto),
  ),
).pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })));

const seedFixtures = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
    ) VALUES
      (${BOT_MAIN}, 'Orchid', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp}),
      (${BOT_ALPHA}, 'Cedar', 'blue', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${BOT_BETA}, 'Birch', 'amber', 'active', 0, 1, ${timestamp}, ${timestamp}),
      (${BOT_OUTSIDER}, 'Maple', 'rose', 'active', 0, 1, ${timestamp}, ${timestamp})
  `;
  const rooms = yield* RoomCrudService.RoomCrudService;
  const created = yield* rooms.createRoom({
    name: "Architecture Review",
    coordinatorBotId: BOT_MAIN,
    memberBotIds: [BOT_ALPHA, BOT_BETA],
    projectId: null,
  });

  const bindMember = (botId: BotId, suffix: string) =>
    Effect.gen(function* () {
      const bindingId = BindingId.make(`binding-${suffix}`);
      const threadId = ThreadId.make(`thread-${suffix}`);
      yield* sql`
        INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
          ${threadId}, json_object(
            'id', ${threadId},
            'projectId', ${ProjectId.make("proj-room-ctx")},
            'title', ${suffix},
            'runtimeMode', 'auto',
            'interactionMode', 'default',
            'activeProviderThreadId', NULL,
            'createdAt', ${timestamp},
            'updatedAt', ${timestamp},
            'archivedAt', NULL,
            'deletedAt', NULL
          )
        )
      `;
      yield* sql`
        INSERT INTO exodus_execution_bindings (
          binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
          status, version, created_at, updated_at
        ) VALUES (
          ${bindingId}, ${created.room.conversationId}, ${botId}, 'room_member', 1, NULL,
          '/workspace', ${threadId}, 'valid', 1, ${timestamp}, ${timestamp}
        )
      `;
      return { bindingId, threadId };
    });

  const alphaBinding = yield* bindMember(BOT_ALPHA, "alpha");
  const betaBinding = yield* bindMember(BOT_BETA, "beta");

  const mainThreadId = ThreadId.make("thread-main-only");
  const mainBindingId = BindingId.make("binding-main-only");
  const mainConvId = created.room.conversationId;
  const botMainConv = "conv-main-only";
  yield* sql`
    INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
      ${mainThreadId}, json_object(
        'id', ${mainThreadId},
        'projectId', ${ProjectId.make("proj-room-ctx")},
        'title', 'Main',
        'runtimeMode', 'auto',
        'interactionMode', 'default',
        'activeProviderThreadId', NULL,
        'createdAt', ${timestamp},
        'updatedAt', ${timestamp},
        'archivedAt', NULL,
        'deletedAt', NULL
      )
    )
  `;
  yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (
      ${botMainConv}, 'main', ${BOT_MAIN}, NULL, 1, ${timestamp}, ${timestamp}
    )
  `;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at
    ) VALUES (
      ${mainBindingId}, ${botMainConv}, ${BOT_MAIN}, 'bot_main', 1, NULL,
      '/workspace', ${mainThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
  void mainConvId;

  const insertRoomMessage = (input: {
    readonly messageId: MessageId;
    readonly seq: number;
    readonly bodyText: string;
    readonly status: "committed" | "interrupted" | "publishing" | "deleted";
    readonly botId?: BotId;
    readonly replyToMessageId?: MessageId | null;
    readonly mentionsJson?: string;
    readonly deletedAt?: string | null;
  }) =>
    Effect.gen(function* () {
      const sourceId = SourceId.make(`room-message:${input.messageId}`);
      const authorKind = input.botId === undefined ? "user" : "bot";
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
          author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
        ) VALUES (
          ${sourceId}, 'room', ${created.room.roomId}, 'room_message', ${created.room.roomId},
          ${input.messageId}, ${authorKind}, ${input.botId ?? null}, 1, 'digest-' || ${input.messageId},
          ${input.status === "interrupted" || input.status === "publishing" ? "interrupted" : "committed"},
          ${timestamp}, ${input.deletedAt ?? null}
        )
      `;
      yield* sql`
        INSERT INTO exodus_room_messages (
          message_id, room_id, seq, author_kind, author_bot_id, source_id,
          revision, publication_status, reply_to_message_id, mentions_json, body_text,
          native_thread_id, native_run_id, native_message_id, created_at, updated_at
        ) VALUES (
          ${input.messageId}, ${created.room.roomId}, ${input.seq}, ${authorKind}, ${input.botId ?? null},
          ${sourceId}, 1, ${input.status}, ${input.replyToMessageId ?? null},
          ${input.mentionsJson ?? "[]"}, ${input.bodyText}, NULL, NULL, NULL, ${timestamp}, ${timestamp}
        )
      `;
      return sourceId;
    });

  const insertDelivery = (input: {
    readonly commandId: CommandId;
    readonly messageId: MessageId;
    readonly botId: BotId;
    readonly bindingId: BindingId;
    readonly threadId: ThreadId;
  }) =>
    sql`
      INSERT INTO exodus_recipient_deliveries (
        delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id,
        binding_generation, command_id, frozen_input_json, status, native_thread_id, version,
        created_at, updated_at
      ) VALUES (
        ${DeliveryId.make(`deliv-${input.commandId}`)}, ${created.room.roomId},
        ${input.messageId}, 1, ${input.botId}, ${input.bindingId}, 1, ${input.commandId},
        '{}', 'native_accepted', ${input.threadId}, 1, ${timestamp}, ${timestamp}
      )
    `;

  return {
    room: created.room,
    alphaBinding,
    betaBinding,
    mainBinding: { bindingId: mainBindingId, threadId: mainThreadId },
    insertRoomMessage,
    insertDelivery,
  };
});

it.effect(
  "injects only committed prior Room history for room_member turns and ignores private transcripts",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const provider = yield* RoomContextProvider;
      const assembler = yield* ContextAssembler.ContextAssembler;
      const { room, alphaBinding, betaBinding, mainBinding, insertRoomMessage, insertDelivery } =
        yield* seedFixtures;

      const committedUserMsg = MessageId.make("room-msg-1");
      const committedSource = yield* insertRoomMessage({
        messageId: committedUserMsg,
        seq: 1,
        bodyText: "Initial Room decision",
        status: "committed",
      });
      yield* sql`UPDATE exodus_rooms SET next_seq = 2 WHERE room_id = ${room.roomId}`;

      // Private native transcript on Alpha's thread MUST NOT appear in Beta's Room context.
      yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        'alpha-private-native-1', ${alphaBinding.threadId}, NULL, NULL, 'assistant',
        0, ${timestamp}, ${timestamp},
        '{"text":"ALPHA_PRIVATE_TRANSCRIPT_NEVER_OFFICIAL"}'
      )
    `;

      // Interrupted reply, still-publishing reply, and deleted message must NEVER enter Room history.
      const interruptedRunId = RunId.make("run-alpha-interrupted");
      const startedInterrupted = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: alphaBinding.bindingId,
        bindingGeneration: ONE,
        nativeThreadId: alphaBinding.threadId,
        nativeRunId: interruptedRunId,
        nativeMessageId: NativeMessageId.make("native-interrupted"),
        bodyText: "Partial interrupted draft",
      });
      assert.equal(startedInterrupted.kind, "published");
      if (startedInterrupted.kind !== "published") return;
      const interruptedRow = startedInterrupted.message;
      assert.isDefined(interruptedRow);
      // Mark as interrupted manually to simulate stop/failure truncation.
      yield* sql`
      UPDATE exodus_room_messages SET publication_status = 'interrupted'
      WHERE message_id = ${startedInterrupted.message.messageId}
    `;

      const deletedMsg = MessageId.make("room-msg-deleted");
      const deletedSource = yield* insertRoomMessage({
        messageId: deletedMsg,
        seq: 3,
        bodyText: "Retracted secret",
        status: "deleted",
        deletedAt: timestamp,
      });
      yield* sql`UPDATE exodus_rooms SET next_seq = 4 WHERE room_id = ${room.roomId}`;

      const publishingReply = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: alphaBinding.bindingId,
        bindingGeneration: ONE,
        nativeThreadId: alphaBinding.threadId,
        nativeRunId: RunId.make("run-alpha-publishing"),
        nativeMessageId: NativeMessageId.make("native-publishing"),
        bodyText: "Still streaming unfinished text",
      });
      assert.equal(publishingReply.kind, "published");

      // Committed reply by Alpha
      const alphaCommitted = yield* beginRoomReply({
        roomId: room.roomId,
        botId: BOT_ALPHA,
        bindingId: alphaBinding.bindingId,
        bindingGeneration: ONE,
        nativeThreadId: alphaBinding.threadId,
        nativeRunId: RunId.make("run-alpha-committed"),
        nativeMessageId: NativeMessageId.make("native-committed"),
        bodyText: "Alpha initial draft",
      });
      assert.equal(alphaCommitted.kind, "published");
      if (alphaCommitted.kind !== "published") return;
      const committedAlpha = yield* commitRoomReply({
        roomId: room.roomId,
        messageId: alphaCommitted.message.messageId,
        botId: BOT_ALPHA,
        bindingId: alphaBinding.bindingId,
        bindingGeneration: ONE,
        bodyText: "Alpha official committed reply",
      });
      assert.equal(committedAlpha.kind, "committed");

      // Trigger message referencing interrupted + deleted sources in replyTo & mentions
      const triggerMsg = MessageId.make("room-msg-trigger");
      yield* sql`UPDATE exodus_rooms SET next_seq = 10 WHERE room_id = ${room.roomId}`;
      const triggerSource = yield* insertRoomMessage({
        messageId: triggerMsg,
        seq: 10,
        bodyText: "@Birch respond based on official history",
        status: "committed",
        replyToMessageId: startedInterrupted.message.messageId,
        mentionsJson: JSON.stringify([
          {
            kind: "resource",
            resourceKind: "source",
            sourceRef: { sourceId: deletedSource, revision: 1 },
          },
        ]),
      });

      const futureCommitted = MessageId.make("room-msg-future");
      yield* insertRoomMessage({
        messageId: futureCommitted,
        seq: 11,
        bodyText: "Future message after trigger seq",
        status: "committed",
      });

      const triggerCmdId = CommandId.make("room-delivery:beta-turn:0");
      yield* insertDelivery({
        commandId: triggerCmdId,
        messageId: triggerMsg,
        botId: BOT_BETA,
        bindingId: betaBinding.bindingId,
        threadId: betaBinding.threadId,
      });

      const betaSnapshot = {
        snapshotId: "snap-beta-1",
        bindingId: betaBinding.bindingId,
        bindingGeneration: ONE,
        conversationId: room.conversationId,
        projectId: null,
        t3ThreadId: betaBinding.threadId,
        workspaceIdentity: { kind: "projectless", reason: "room_projectless" },
        modelSelection: { provider: "pi", model: "local/model" },
        allowedSkillIds: [],
        allowedToolIds: [ToolId.make("tool_search")],
        toolPolicyRevision: Revision.make(1),
        explicitSources: [],
        createdAt: timestamp,
      } as never;

      const turn = {
        threadId: betaBinding.threadId,
        message: { messageId: NativeMessageId.make(triggerCmdId) },
      };
      const refs = yield* provider.readTurnReferences({
        snapshot: betaSnapshot,
        threadId: turn.threadId,
        userMessageId: turn.message.messageId,
      });
      expect(yield* mergeRoomRefs(provider, betaSnapshot, true, turn, refs)).toBe(refs);

      expect(refs.map((ref) => ref.source.sourceId)).toEqual([
        committedSource,
        alphaCommitted.message.sourceId,
      ]);
      expect(refs.map((ref) => ref.text)).not.toContain("Partial interrupted draft");
      expect(refs.map((ref) => ref.text)).not.toContain("Retracted secret");
      expect(refs.map((ref) => ref.text)).not.toContain("Still streaming unfinished text");
      expect(refs.map((ref) => ref.text)).not.toContain("Future message after trigger seq");
      expect(refs.map((ref) => ref.text)).not.toContain("ALPHA_PRIVATE_TRANSCRIPT_NEVER_OFFICIAL");
      expect(refs.some((ref) => ref.source.sourceId === triggerSource)).toBe(false);

      // Feed through ContextAssembler and verify SourceAuthorization preserves authorized room sources.
      const assembled = yield* assembler.assemble({
        caller: {
          bindingId: betaBinding.bindingId,
          conversationId: room.conversationId,
          botId: BOT_BETA,
          kind: "room_member",
          generation: ONE,
          projectId: null,
          threadId: betaBinding.threadId,
        },
        personaVersionRefs: persona.personaVersionRefs,
        capabilities: { allowedToolIds: [] },
        budget: {
          totalBudget: 50_000,
          reservedOutputBudget: 4_000,
          maxPersonaDocumentChars: 4_000,
          maxStableSectionBudget: 16_000,
        },
        current: { author: { kind: "user" }, text: "@Birch respond based on official history" },
        references: refs,
      });
      expect(assembled.kind).toBe("prepared");
      if (assembled.kind === "prepared") {
        expect(assembled.dynamicContext).toContain("Initial Room decision");
        expect(assembled.dynamicContext).toContain("Alpha official committed reply");
        expect(assembled.dynamicContext).not.toContain("ALPHA_PRIVATE_TRANSCRIPT_NEVER_OFFICIAL");
        expect(assembled.dynamicContext).not.toContain("Partial interrupted draft");
      }

      // Non-room threads always receive zero Room references.
      const mainRefs = yield* provider.readTurnReferences({
        snapshot: {
          ...(betaSnapshot as Record<string, unknown>),
          bindingId: mainBinding.bindingId,
          t3ThreadId: mainBinding.threadId,
        } as never,
        threadId: mainBinding.threadId,
        userMessageId: NativeMessageId.make("main-user-msg-1"),
      });
      expect(mainRefs).toEqual([]);

      yield* sql`
        UPDATE exodus_room_messages SET revision = 2, body_text = 'Replacement at revision two'
        WHERE message_id = ${committedUserMsg}
      `;
      yield* sql`
        UPDATE exodus_source_refs SET revision = 2, digest = 'revision-two'
        WHERE source_id = ${committedSource}
      `;
      yield* sql`
        UPDATE exodus_room_messages SET mentions_json = ${JSON.stringify([
          {
            kind: "resource",
            resourceKind: "source",
            sourceRef: { sourceId: committedSource, revision: 1 },
          },
        ])} WHERE message_id = ${triggerMsg}
      `;
      const cited = yield* provider.readTurnReferences({
        snapshot: betaSnapshot,
        threadId: betaBinding.threadId,
        userMessageId: NativeMessageId.make(triggerCmdId),
      });
      expect(cited.filter(({ source }) => source.sourceId === committedSource)).toMatchObject([
        { source: { revision: 1 }, text: "" },
      ]);
      const staleAssembly = yield* assembler.assemble({
        caller: {
          bindingId: betaBinding.bindingId,
          conversationId: room.conversationId,
          botId: BOT_BETA,
          kind: "room_member",
          generation: ONE,
          projectId: null,
          threadId: betaBinding.threadId,
        },
        personaVersionRefs: persona.personaVersionRefs,
        capabilities: { allowedToolIds: [] },
        budget: {
          totalBudget: 50_000,
          reservedOutputBudget: 4_000,
          maxPersonaDocumentChars: 4_000,
          maxStableSectionBudget: 16_000,
        },
        current: { author: { kind: "user" }, text: "Read the cited revision" },
        references: cited,
      });
      expect(staleAssembly.evidence.excludedMaterials).toContainEqual(
        expect.objectContaining({
          sourceId: committedSource,
          revision: 1,
          reason: "revision_mismatch",
        }),
      );
      expect(staleAssembly).toMatchObject({
        kind: "prepared",
        dynamicContext: expect.not.stringContaining("Replacement at revision two"),
      });

      // Cross-room outsider member in another Room is denied access to Room 1's SourceRefs.
      const otherRoom = yield* (yield* RoomCrudService.RoomCrudService).createRoom({
        name: "Other Room",
        coordinatorBotId: BOT_OUTSIDER,
        memberBotIds: [],
        projectId: null,
      });
      const outsiderThreadId = ThreadId.make("thread-outsider");
      const outsiderBindingId = BindingId.make("binding-outsider");
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
        status, version, created_at, updated_at
      ) VALUES (
        ${outsiderBindingId}, ${otherRoom.room.conversationId}, ${BOT_OUTSIDER}, 'room_member',
        1, NULL, '/workspace', ${outsiderThreadId}, 'valid', 1, ${timestamp}, ${timestamp}
      )
    `;
      const outsiderAssembled = yield* assembler.assemble({
        caller: {
          bindingId: outsiderBindingId,
          conversationId: otherRoom.room.conversationId,
          botId: BOT_OUTSIDER,
          kind: "room_member",
          generation: ONE,
          projectId: null,
          threadId: outsiderThreadId,
        },
        personaVersionRefs: persona.personaVersionRefs,
        capabilities: { allowedToolIds: [] },
        budget: {
          totalBudget: 50_000,
          reservedOutputBudget: 4_000,
          maxPersonaDocumentChars: 4_000,
          maxStableSectionBudget: 16_000,
        },
        current: { author: { kind: "user" }, text: "outsider check" },
        references: refs,
      });
      expect(outsiderAssembled.kind).toBe("prepared");
      if (outsiderAssembled.kind === "prepared") {
        expect(outsiderAssembled.evidence.selectedSources).toEqual([]);
        expect(outsiderAssembled.dynamicContext).not.toContain("Initial Room decision");
      }
    }).pipe(Effect.provide(testLayer)),
);

it.effect(
  "resolves an anchored citation beyond recent history and rechecks membership before returning official text",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const provider = yield* RoomContextProvider;
      const { room, betaBinding, insertRoomMessage, insertDelivery } = yield* seedFixtures;
      const oldMessage = MessageId.make("old-cited-message");
      const oldSource = yield* insertRoomMessage({
        messageId: oldMessage,
        seq: 1,
        status: "committed",
        bodyText: "Official text outside the recent window",
      });
      const excerptOnlySource = yield* insertRoomMessage({
        messageId: MessageId.make("ordinary-excerpt"),
        seq: 2,
        status: "committed",
        bodyText: "Ordinary quotation has no formal identity",
      });
      for (let seq = 3; seq <= 20; seq++) {
        yield* insertRoomMessage({
          messageId: MessageId.make(`recent-${seq}`),
          seq,
          status: "committed",
          bodyText: `Recent ${seq}`,
        });
      }
      const trigger = MessageId.make("citation-trigger");
      yield* insertRoomMessage({
        messageId: trigger,
        seq: 21,
        status: "committed",
        bodyText: "Selected words from an old message",
      });
      const future = MessageId.make("future-citation");
      const futureSource = yield* insertRoomMessage({
        messageId: future,
        seq: 22,
        status: "committed",
        bodyText: "Later text must not enter this turn",
      });
      const commandId = CommandId.make("room-delivery:anchored-citation:0");
      yield* insertDelivery({ commandId, messageId: trigger, botId: BOT_BETA, ...betaBinding });
      const input = {
        threadId: betaBinding.threadId,
        userMessageId: NativeMessageId.make(commandId),
        snapshot: { bindingId: betaBinding.bindingId, bindingGeneration: ONE } as never,
      };
      const ordinary = yield* provider.readTurnReferences(input);
      expect(ordinary.some(({ source }) => source.sourceId === oldSource)).toBe(false);
      yield* sql`UPDATE exodus_room_messages SET mentions_json = ${JSON.stringify([
        {
          kind: "resource",
          resourceKind: "source",
          messageRef: { roomId: room.roomId, messageId: oldMessage },
        },
        {
          kind: "resource",
          resourceKind: "source",
          messageRef: { roomId: "another-room", messageId: "ordinary-excerpt" },
        },
        {
          kind: "resource",
          resourceKind: "source",
          messageRef: { roomId: room.roomId, messageId: future },
        },
      ])} WHERE message_id = ${trigger}`;
      const cited = yield* provider.readTurnReferences(input);
      expect(cited.find(({ source }) => source.sourceId === oldSource)?.text).toBe(
        "Official text outside the recent window",
      );
      expect(cited.some(({ source }) => source.sourceId === excerptOnlySource)).toBe(false);
      expect(cited.some(({ source }) => source.sourceId === futureSource)).toBe(false);
      yield* sql`UPDATE exodus_source_refs SET deleted_at = ${timestamp} WHERE source_id = ${oldSource}`;
      expect(
        (yield* provider.readTurnReferences(input)).some(
          ({ source }) => source.sourceId === oldSource,
        ),
      ).toBe(false);
      yield* sql`UPDATE exodus_room_members SET status = 'removed', removed_at = ${timestamp}
      WHERE room_id = ${room.roomId} AND bot_id = ${BOT_BETA}`;
      expect(yield* provider.readTurnReferences(input)).toEqual([]);
    }).pipe(Effect.provide(testLayer)),
);

it.effect("propagates a Room history query fault to the turn caller", () =>
  Effect.gen(function* () {
    const { betaBinding } = yield* seedFixtures;
    const sql = yield* SqlClient.SqlClient;
    const provider = yield* RoomContextProvider;
    yield* sql`ALTER TABLE exodus_room_messages RENAME TO unavailable_room_messages`;
    const failure = yield* Effect.flip(
      provider.readTurnReferences({
        snapshot: { bindingId: betaBinding.bindingId, bindingGeneration: ONE } as never,
        threadId: betaBinding.threadId,
        userMessageId: NativeMessageId.make("fixture-trigger"),
      }),
    );
    expect(failure).toEqual({ _tag: "internal_fault" });
  }).pipe(Effect.provide(testLayer)),
);
