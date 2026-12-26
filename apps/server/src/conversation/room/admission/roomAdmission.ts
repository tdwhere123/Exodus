import {
  CommandId,
  MessageId as NativeMessageId,
  PositiveInt,
  BotId,
  DeliveryId,
  EntityVersion,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type {
  CommandEnvelope,
  CommandError,
  CommandReceipt,
  ExodusCommandTag,
} from "@exodus/contracts/protocol/command";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  MessageId,
  RecipientDeliveryFrozenInput,
  RoomMention as RoomMentionSchema,
  RoomSendMessageCommand,
  SendRoomMessagePayload,
  type RecipientDelivery,
  type Room,
  type RoomMessage,
} from "@exodus/contracts/conversation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { RoomInvitationOrigin } from "../../../access/disclosure/roomInvitationAuthority.ts";
import { enforceRoomUsageBudgetInTx } from "../../../execution/usage/usageBudget.ts";
import { CommandAdmission } from "../../../execution/binding/CommandAdmission.ts";
import { readBotSkillConfigs } from "../../../bot/identity/botSkills.ts";
import { resolveFrozenToolIds } from "../../../execution/context/frozenToolAdmission.ts";
import {
  fingerprintRequest,
  isCommandReceiptFor,
  readReceipt,
} from "../../../protocol/command/UnifiedCommandReceiptStore.ts";
import { executionDispatchSelection } from "../../../execution/binding/executionStart.ts";
import { mainMessageDigest } from "../../../source/reader/mainMessageSources.ts";
import {
  prepareRoomUploads,
  registerRoomAttachments,
  releaseUnusedRoomUploads,
  type RoomAttachment,
} from "../timeline/roomAttachmentSources.ts";
import { readRoomByIdInTx } from "../crud/roomStore.ts";
import { routeRoomMessage } from "../routing/roomRouting.ts";
import {
  type PreparedRoomMember,
  discardUnusedRoomScratch,
  establishRoomMemberBinding,
  invalidRoomTarget,
  prepareRoomMemberExecution,
  readActiveRoomBotIds,
  readRoomMemberTarget,
  sameRoomMemberTarget,
} from "./roomMemberBindings.ts";

type AdmissionWrite = Effect.Success<Parameters<CommandAdmission["Service"]["admit"]>[1]>;
type RoomDispatch = AdmissionWrite["effects"][number];
const revision = Revision.make(1);
const decodeSend = Schema.decodeUnknownEffect(
  SendRoomMessagePayload.check(
    // Only resource mentions and a reply link can be stored alongside the text
    // without a delivery snapshot.
    Schema.makeFilter(
      (input) =>
        !input.recordOnly ||
        (!input.mentions?.some((mention) => mention.kind === "bot") &&
          !input.attachments?.length &&
          input.composerContext === undefined &&
          !input.heldQueueDispositions?.length),
    ),
  ),
);
const MessageInputs = Schema.Struct({
  attachments: SendRoomMessagePayload.fields.attachments,
  composerContext: SendRoomMessagePayload.fields.composerContext,
});
const RecipientQueueDisposition = SendRoomMessagePayload.fields.heldQueueDispositions.schema.value;
const FrozenRoomQueueControl = Schema.Struct({
  observedPauseVersion: Schema.NullOr(PositiveInt),
  disposition: Schema.NullOr(RecipientQueueDisposition),
});
export const StoredRoomDeliveryInput = Schema.Struct({
  ...RecipientDeliveryFrozenInput.fields,
  dispatchRequestId: RequestId,
  roomRevision: Revision,
  memberRevision: Revision,
  coordinatorBotId: BotId,
  inputs: MessageInputs,
  queueControl: Schema.optionalKey(FrozenRoomQueueControl),
  invitationOrigin: Schema.optionalKey(RoomInvitationOrigin),
});
export type StoredRoomDeliveryInput = typeof StoredRoomDeliveryInput.Type;
const encodeStoredDelivery = Schema.encodeEffect(Schema.fromJsonString(StoredRoomDeliveryInput));
const encodeMentions = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(RoomMentionSchema)));

export const encodeRoomDeliveryInput = Effect.fn("RoomAdmission.encodeDeliveryInput")(function* (
  input: StoredRoomDeliveryInput,
) {
  return yield* encodeStoredDelivery(input).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
});

export function publicRoomDeliveryInput(
  input: StoredRoomDeliveryInput,
): RecipientDeliveryFrozenInput {
  const {
    dispatchRequestId: _request,
    roomRevision: _room,
    memberRevision: _member,
    coordinatorBotId: _coordinator,
    inputs: _inputs,
    queueControl: _queueControl,
    invitationOrigin: _invitationOrigin,
    ...frozen
  } = input;
  return frozen;
}

function roomDeliveryId(messageId: MessageId, botId: string): DeliveryId {
  return DeliveryId.make(mainMessageDigest(JSON.stringify([messageId, botId])));
}

export const roomDeliveryCommandId = (deliveryId: DeliveryId, retryCount: number) =>
  CommandId.make(`room-delivery:${deliveryId}:${retryCount}`);
export const roomNativeMessageId = (commandId: CommandId) => NativeMessageId.make(commandId);

const readRoomCommandReplayImpl = Effect.fn("RoomAdmission.readReplay")(function* (
  envelope: CommandEnvelope,
): Effect.fn.Return<CommandReceipt | undefined, CommandError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;
  const stored = yield* readReceipt(sql, envelope.requestId).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  if (stored === undefined) return undefined;
  const fingerprint = fingerprintRequest(envelope);
  if (
    stored.requestDigest !== fingerprint.requestDigest ||
    stored.payloadHash !== fingerprint.payloadHash ||
    !isCommandReceiptFor(stored.receipt, envelope.command)
  ) {
    return yield* Effect.fail({ _tag: "request_conflict", requestId: envelope.requestId } as const);
  }
  return stored.receipt;
});

export function readRoomCommandReplay<K extends ExodusCommandTag>(
  envelope: CommandEnvelope<K> & { readonly command: K },
): Effect.Effect<CommandReceipt<K> | undefined, CommandError, SqlClient.SqlClient>;
export function readRoomCommandReplay(envelope: CommandEnvelope) {
  return readRoomCommandReplayImpl(envelope);
}

const loadRouting = Effect.fn("RoomAdmission.route")(function* ({
  roomId,
  mentions = [],
  recordOnly,
}: SendRoomMessagePayload) {
  const room = yield* readRoomByIdInTx(roomId).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : invalidRoomTarget)),
  );
  if (room === undefined) return yield* Effect.fail(invalidRoomTarget);
  if (recordOnly) return { room, botIds: [] };
  const activeBotIds = yield* readActiveRoomBotIds(room);
  const recipients = routeRoomMessage({
    coordinatorBotId: room.coordinatorBotId,
    activeBotIds,
    mentions,
  });
  if (Result.isFailure(recipients)) return yield* Effect.fail(recipients.failure);
  return { room, botIds: recipients.success };
});

const assertReplyTarget = Effect.fn("RoomAdmission.validateReply")(function* (
  roomId: Room["roomId"],
  replyToMessageId: MessageId | null,
) {
  if (replyToMessageId === null) return;
  const sql = yield* SqlClient.SqlClient;
  const [reply] = yield* sql`
    SELECT 1 FROM exodus_room_messages WHERE room_id = ${roomId}
      AND message_id = ${replyToMessageId} AND publication_status IN ('committed', 'interrupted')
  `;
  if (reply === undefined) return yield* Effect.fail(invalidRoomTarget);
});

type RoomQueueWrite =
  | {
      readonly kind: "send";
      readonly choices: ReadonlyArray<typeof RecipientQueueDisposition.Type>;
    }
  | { readonly kind: "retry"; readonly frozen: StoredRoomDeliveryInput["queueControl"] };

/** Only a matching, fresh human queue decision may release or discard a held queue. */
const resolveRoomQueueWrite = Effect.fn("RoomAdmission.resolveQueueWrite")(function* (
  target: PreparedRoomMember["target"],
  control: RoomQueueWrite,
) {
  const sql = yield* SqlClient.SqlClient;
  const [confirmed] = yield* sql<{ pauseVersion: number | null; held: number }>`
    SELECT json_extract(payload_json, '$.queuePause.version') AS pauseVersion,
      json_type(payload_json, '$.queuePause.hold') = 'object' AS held
    FROM exodus_threads WHERE thread_id = ${target.threadId}
      AND deleted_at IS NULL
  `;
  const observedPauseVersion =
    confirmed?.pauseVersion == null ? null : PositiveInt.make(confirmed.pauseVersion);
  const matchesRecipient = (choice: typeof RecipientQueueDisposition.Type) =>
    choice.botId === target.bot.botId && choice.bindingId === target.bindingId;
  const queueControl =
    control.kind === "send"
      ? {
          observedPauseVersion,
          disposition: control.choices.find(matchesRecipient) ?? null,
        }
      : control.frozen;
  const choice = queueControl?.disposition;
  const heldQueueDisposition =
    confirmed?.held === 1 &&
    choice != null &&
    matchesRecipient(choice) &&
    choice.expectedPauseVersion === queueControl?.observedPauseVersion &&
    choice.expectedPauseVersion === observedPauseVersion
      ? { action: choice.action, expectedPauseVersion: choice.expectedPauseVersion }
      : undefined;
  return { threadExists: confirmed !== undefined, queueControl, heldQueueDisposition };
});

export function roomDeliveryPrompt(
  bodyText: string,
  origin: StoredRoomDeliveryInput["invitationOrigin"],
) {
  // A model's public Room post is carried by the authorized SourceRef, never by
  // the native command entry's verbatim text (including on operator retry).
  if (origin?.parentDeliveryId !== undefined)
    return "Read the attributed public Room reply in the attached conversation context and respond in this Room.";
  if (origin?.allowReply)
    return (
      bodyText +
      "\n\nIf the coordinator needs your conclusion, use exodus_room_reply_to_inviter once. The reply is public."
    );
  return bodyText;
}

export const prepareRoomDeliveryWrite = Effect.fn("RoomAdmission.prepareDeliveryWrite")(
  function* (input: {
    readonly room: Room;
    readonly prepared: PreparedRoomMember;
    readonly message: Pick<RoomMessage, "sourceId" | "revision" | "bodyText">;
    readonly commandId: CommandId;
    readonly requestId: CommandEnvelope["requestId"];
    readonly inputs: typeof MessageInputs.Type;
    readonly now: Room["updatedAt"];
    readonly invitationOrigin?: StoredRoomDeliveryInput["invitationOrigin"];
    readonly queueControl: RoomQueueWrite;
  }) {
    const { room, prepared, message, commandId, now, invitationOrigin } = input;
    const startedBy =
      invitationOrigin === undefined
        ? ({ createdBy: "user", creationSource: "web" } as const)
        : ({ createdBy: "agent", creationSource: "mcp" } as const);
    const { target, modelSelection, workspaceIdentity, allowedSkillIds } = prepared;
    const { threadExists, queueControl, heldQueueDisposition } = yield* resolveRoomQueueWrite(
      target,
      input.queueControl,
    );
    const snapshotId = ExecutionSnapshotId.make(`snapshot:${commandId}`);
    const sources = [{ sourceId: message.sourceId, revision: message.revision }];
    const frozenInput: StoredRoomDeliveryInput = {
      bindingGeneration: target.generation,
      modelSelection,
      sources,
      executionSnapshotId: snapshotId,
      allowedSkillIds,
      dispatchRequestId: input.requestId,
      roomRevision: room.revision,
      memberRevision: target.memberRevision,
      coordinatorBotId: room.coordinatorBotId,
      inputs: input.inputs,
      ...(queueControl === undefined ? {} : { queueControl }),
      ...(invitationOrigin === undefined ? {} : { invitationOrigin }),
    };
    const model = executionDispatchSelection(modelSelection);
    const effect: RoomDispatch = {
      threadId: target.threadId,
      request: {
        type: "exodus.native.dispatch",
        create: !threadExists
          ? {
              type: "thread.create",
              projectId: prepared.nativeProjectId,
              title: room.name,
              modelSelection: model,
              runtimeMode: prepared.runtimeMode,
              interactionMode: "default",
              branch: null,
              worktreePath: prepared.cwd,
              ...startedBy,
            }
          : null,
        message: {
          type: "message.dispatch",
          messageId: roomNativeMessageId(commandId),
          text: roomDeliveryPrompt(message.bodyText, invitationOrigin),
          modelSelection: model,
          attachments: input.inputs.attachments ?? [],
          ...(input.inputs.composerContext === undefined
            ? {}
            : { context: input.inputs.composerContext }),
          dispatchMode: { type: "queue_after_active" },
          ...(heldQueueDisposition === undefined ? {} : { heldQueueDisposition }),
          ...startedBy,
        },
      },
      snapshot: {
        snapshotId,
        bindingId: target.bindingId,
        bindingGeneration: target.generation,
        conversationId: room.conversationId,
        projectId: target.projectId,
        t3ThreadId: target.threadId,
        workspaceIdentity,
        modelSelection,
        allowedSkillIds,
        allowedToolIds: yield* resolveFrozenToolIds({
          kind: "room_member",
          botId: target.bot.botId,
          grantedProjectId: target.projectId,
          canReplyToRoomInviter: invitationOrigin?.allowReply === true,
          isHumanRoomCoordinator:
            invitationOrigin === undefined &&
            target.bot.botId === room.coordinatorBotId &&
            target.projectId === room.projectId,
        }),
        toolPolicyRevision: revision,
        explicitSources: sources,
        createdAt: now,
      },
    };
    return { frozenInput, effect };
  },
);

export const revalidateRoomMember = Effect.fn("RoomAdmission.revalidateMember")(function* (
  room: Room,
  prepared: PreparedRoomMember,
  scope: Room["projectId"] = room.projectId,
  reconciledRetry?: DeliveryId,
) {
  const live = yield* readRoomMemberTarget(room, prepared.target.bot.botId, scope);
  // Check the whole initial recipient set before inserting any of its reservations.
  const block = yield* enforceRoomUsageBudgetInTx({ botId: live.bot.botId, reconciledRetry });
  if (block)
    return yield* Effect.fail({
      _tag: "configuration_unavailable" as const,
      message: block.reason,
    });
  const configs = yield* readBotSkillConfigs(live.bot.botId);
  if (
    !sameRoomMemberTarget(live, prepared.target) ||
    configs.length !== prepared.configs.length ||
    configs.some(({ skillId, enabled, version }, index) => {
      const previous = prepared.configs[index];
      return (
        previous?.skillId !== skillId ||
        previous.enabled !== enabled ||
        previous.version !== version
      );
    })
  ) {
    return yield* Effect.fail(invalidRoomTarget);
  }
});

export const publishRoomMessage = Effect.fn("RoomAdmission.publishMessage")(function* (
  room: Room,
  requestId: CommandEnvelope["requestId"],
  draft: Pick<RoomMessage, "author" | "bodyText" | "mentions" | "replyToMessageId" | "recordOnly">,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [allocated] = yield* sql<{ seq: number }>`
    UPDATE exodus_rooms SET next_seq = next_seq + 1 WHERE room_id = ${room.roomId}
    RETURNING next_seq - 1 AS seq
  `;
  if (allocated === undefined) return yield* Effect.fail(invalidRoomTarget);
  const messageId = MessageId.make(`room-message:${requestId}`);
  const sourceId = SourceId.make(messageId);
  const message: RoomMessage = {
    messageId,
    roomId: room.roomId,
    sourceId,
    seq: PositiveInt.make(allocated.seq),
    ...draft,
    revision,
    publicationStatus: "committed",
    nativeSource: null,
    createdAt: now,
    updatedAt: now,
  };
  const mentionsJson = yield* encodeMentions(message.mentions).pipe(
    Effect.mapError(() => ({ _tag: "internal_fault" }) as const),
  );
  const authorBotId = message.author.kind === "bot" ? message.author.botId : null;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind, author_bot_id,
      revision, digest, publication_status, created_at
    ) VALUES (
      ${sourceId}, 'room', ${room.roomId}, 'room_message', ${room.roomId}, ${messageId}, ${message.author.kind}, ${authorBotId},
      ${revision}, ${mainMessageDigest(message.bodyText)}, 'committed', ${now}
    )
  `;
  yield* sql`
    INSERT INTO exodus_room_messages (
      message_id, room_id, seq, author_kind, author_bot_id, source_id, revision, publication_status,
      reply_to_message_id, mentions_json, body_text, record_only, created_at, updated_at
    ) VALUES (
      ${messageId}, ${room.roomId}, ${message.seq}, ${message.author.kind}, ${authorBotId}, ${sourceId}, ${revision}, 'committed',
      ${message.replyToMessageId}, ${mentionsJson}, ${message.bodyText},
      ${message.recordOnly === undefined ? null : Number(message.recordOnly)}, ${now}, ${now}
    )
  `;
  return message;
});

export const admitRecipient = Effect.fn("RoomAdmission.admitRecipient")(function* (
  room: Room,
  message: RoomMessage,
  prepared: PreparedRoomMember,
  requestId: CommandEnvelope["requestId"],
  {
    attachments,
    composerContext,
    heldQueueDispositions,
  }: Pick<SendRoomMessagePayload, "attachments" | "composerContext" | "heldQueueDispositions">,
  invitationOrigin?: StoredRoomDeliveryInput["invitationOrigin"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { bot, bindingId, generation } = prepared.target;
  const now = message.createdAt;
  const changes = yield* establishRoomMemberBinding(room, prepared.target, prepared.cwd, now);
  const deliveryId = roomDeliveryId(message.messageId, bot.botId);
  const commandId = roomDeliveryCommandId(deliveryId, 0);
  const { frozenInput, effect } = yield* prepareRoomDeliveryWrite({
    room,
    prepared,
    message,
    commandId,
    requestId,
    now,
    queueControl: {
      kind: "send",
      choices: invitationOrigin === undefined ? (heldQueueDispositions ?? []) : [],
    },
    invitationOrigin,
    inputs: {
      ...(attachments === undefined ? {} : { attachments }),
      ...(composerContext === undefined ? {} : { composerContext }),
    },
  });
  const delivery: RecipientDelivery = {
    deliveryId,
    roomId: room.roomId,
    messageId: message.messageId,
    messageRevision: message.revision,
    recipientBotId: bot.botId,
    bindingId,
    frozenInput: publicRoomDeliveryInput(frozenInput),
    commandId,
    retryCount: 0,
    version: EntityVersion.make(1),
    status: "accepted",
    nativeAcceptance: null,
    createdAt: now,
    updatedAt: now,
  };
  const frozenJson = yield* encodeRoomDeliveryInput(frozenInput);
  yield* sql`
    INSERT INTO exodus_recipient_deliveries (
      delivery_id, room_id, message_id, message_revision, recipient_bot_id, binding_id,
      binding_generation, command_id, frozen_input_json, status, version, created_at, updated_at
    ) VALUES (
      ${deliveryId}, ${room.roomId}, ${message.messageId}, ${message.revision}, ${bot.botId}, ${bindingId},
      ${generation}, ${commandId}, ${frozenJson}, 'accepted', 1, ${now}, ${now}
    )
  `;
  changes.push({ kind: "upsert", entity: { entity: "recipient_delivery", value: delivery } });
  return { delivery, changes, effect };
});

const commitRoomMessage = Effect.fn("RoomAdmission.commitMessage")(function* (
  envelope: CommandEnvelope,
  payload: SendRoomMessagePayload,
  preparedRoom: Room,
  prepared: ReadonlyArray<PreparedRoomMember>,
  attachments: ReadonlyArray<RoomAttachment>,
) {
  const { room, botIds } = yield* loadRouting(payload).pipe(
    Effect.mapError((error) => (error._tag === "SqlError" ? error : invalidRoomTarget)),
  );
  if (
    room.revision !== preparedRoom.revision ||
    botIds.length !== prepared.length ||
    botIds.some((botId, index) => botId !== prepared[index]?.target.bot.botId)
  ) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  yield* assertReplyTarget(room.roomId, payload.replyToMessageId ?? null);
  yield* Effect.forEach(prepared, (member) => revalidateRoomMember(room, member), {
    discard: true,
  });
  const message = yield* publishRoomMessage(room, envelope.requestId, {
    author: { kind: "user" },
    bodyText: payload.text,
    recordOnly: payload.recordOnly ?? false,
    mentions: payload.mentions ?? [],
    replyToMessageId: payload.replyToMessageId ?? null,
  });
  yield* registerRoomAttachments(message, attachments).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail({ _tag: "internal_fault" } as const) }),
  );
  const recipients = yield* Effect.forEach(prepared, (member) =>
    admitRecipient(room, message, member, envelope.requestId, payload),
  );
  const changes: Array<DomainProjectionChange> = [
    { kind: "upsert", entity: { entity: "room_message", value: message } },
    ...recipients.flatMap((recipient) => recipient.changes),
  ];
  return {
    value: { message, deliveries: recipients.map((recipient) => recipient.delivery) },
    changes,
    effects: recipients.map((recipient) => recipient.effect),
  };
});

export const admitRoomMessage = Effect.fn("RoomAdmission.send")(function* (
  envelope: CommandEnvelope<typeof RoomSendMessageCommand>,
) {
  const prior = yield* readRoomCommandReplay<typeof RoomSendMessageCommand>(envelope);
  if (prior !== undefined) return prior;
  const payload = yield* decodeSend(envelope.payload).pipe(
    Effect.mapError(() => invalidRoomTarget),
  );
  if (payload.text.trim().length === 0 && (payload.attachments?.length ?? 0) === 0) {
    return yield* Effect.fail(invalidRoomTarget);
  }
  const { room, botIds } = yield* loadRouting(payload);
  yield* assertReplyTarget(room.roomId, payload.replyToMessageId ?? null);
  const admission = yield* CommandAdmission;
  const prepared: Array<PreparedRoomMember> = [];
  const staged = new Map<string, string>();
  return yield* Effect.gen(function* () {
    for (const botId of botIds) {
      const target = yield* readRoomMemberTarget(room, botId);
      prepared.push(yield* prepareRoomMemberExecution(room, target, payload.text));
    }
    const attachments = yield* prepareRoomUploads(room.roomId, payload.attachments ?? [], staged);
    const receipt = yield* admission.admit(
      envelope,
      commitRoomMessage(envelope, payload, room, prepared, attachments),
    );
    return receipt;
  }).pipe(
    Effect.ensuring(releaseUnusedRoomUploads(staged)),
    Effect.ensuring(
      Effect.forEach(prepared, (member) => discardUnboundRoomScratch(member), { discard: true }),
    ),
  );
});

export const discardUnboundRoomScratch = Effect.fn("RoomAdmission.discardUnboundScratch")(
  function* (member: PreparedRoomMember) {
    if (member.allocatedScratchDir === undefined) return;
    const sql = yield* SqlClient.SqlClient;
    const retained = yield* Effect.result(sql`
    SELECT 1 FROM exodus_execution_bindings WHERE binding_id = ${member.target.bindingId}
      AND cwd = ${member.allocatedScratchDir}
  `);
    if (Result.isSuccess(retained) && retained.success.length === 0) {
      yield* discardUnusedRoomScratch(member.allocatedScratchDir);
    }
  },
);
