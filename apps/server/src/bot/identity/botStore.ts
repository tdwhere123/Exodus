import {
  Bot,
  BotId,
  Conversation,
  ConversationId,
  type EntityVersion,
  type PiModelSelection,
  type Revision,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { requireActiveBot } from "../../protocol/command/CommandPreconditions.ts";
import type { PersonaDocuments } from "../persona/storage/PersonaDocuments.ts";

export interface BotRow {
  readonly botId: string;
  readonly name: string;
  readonly avatar: string | null;
  readonly identityColor: string;
  readonly lifecycle: string;
  readonly deletionBarrierAt: string | null;
  readonly isMain: number;
  readonly instanceId: string | null;
  readonly model: string | null;
  readonly effort: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeConversation = Schema.decodeUnknownEffect(Conversation);

const botChange = (value: Bot): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "bot", value },
});

const conversationChange = (value: Conversation): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "conversation", value },
});

const toBot = ({ isMain, instanceId, model, effort, ...row }: BotRow) =>
  decodeBot({
    ...row,
    isMain: isMain === 1,
    defaultModel: instanceId === null ? null : { instanceId, model, effort },
  }).pipe(Effect.orDie);

const BOT_COLUMNS = `
  bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
  deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
  default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
  version, created_at AS createdAt, updated_at AS updatedAt
`;

export const readBotById = Effect.fn("ExodusBotStore.readBotById")(function* (botId: BotId) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<BotRow>`
    SELECT ${sql.unsafe(BOT_COLUMNS)} FROM exodus_bots WHERE bot_id = ${botId}
  `;
  return row === undefined ? undefined : yield* toBot(row);
});

export const listAllBots = Effect.fn("ExodusBotStore.listAllBots")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<BotRow>`
    SELECT ${sql.unsafe(BOT_COLUMNS)} FROM exodus_bots ORDER BY created_at, bot_id
  `;
  return yield* Effect.forEach(rows, toBot);
});

const seedInitialPersonaIfPresent = Effect.fn("ExodusBotStore.seedPersona")(function* (
  botId: BotId,
  personaSeed: string | null | undefined,
  documents: PersonaDocuments["Service"] | undefined,
) {
  if (personaSeed === undefined || personaSeed === null || personaSeed.trim().length === 0) {
    return null as Revision | null;
  }
  if (documents === undefined) {
    return yield* Effect.fail({ _tag: "configuration_unavailable" as const });
  }
  const result = yield* documents.seedInitialAgreement(botId, personaSeed, null).pipe(
    Effect.catchTags({
      PersonaStorageError: () => Effect.fail({ _tag: "internal_fault" as const }),
      PersonaKindNotWritableError: () => Effect.fail({ _tag: "permission_denied" as const }),
      PersonaRevisionNotFoundError: () => Effect.fail({ _tag: "target_invalidated" as const }),
    }),
  );
  if (result.kind !== "committed" || result.document.revision === null) {
    return yield* Effect.fail({ _tag: "internal_fault" as const });
  }
  return result.document.revision;
});

class SeedBotIds extends Context.Reference<ReadonlyMap<string, BotId>>(
  "@exodus/server/bot/identity/botStore/SeedBotIds", { defaultValue: () => new Map() },
) {}

export const withBotSeeds = Effect.fn("ExodusBotStore.withSeeds")(function* <A, E, R>(
  documents: PersonaDocuments["Service"] | undefined,
  items: ReadonlyArray<{ readonly itemKey?: string; readonly personaSeed?: string | null }>,
  use: Effect.Effect<A, E, R>,
) {
  if (documents === undefined) return yield* use;
  const ids = new Map<string, BotId>();
  const blobs = items.flatMap(({ itemKey, personaSeed }) => {
    if (!personaSeed?.trim()) return [];
    const botId = BotId.make(uuidV4Unsafe());
    ids.set(itemKey ?? "", botId);
    return [{ selector: { kind: "self_agreement" as const, botId }, content: personaSeed }];
  });
  return yield* documents.withStagedBlobs(blobs, Effect.provideService(use, SeedBotIds, ids));
});

export const createBotInTx = Effect.fn("ExodusBotStore.createBot")(function* (
  input: {
    readonly name: string;
    readonly avatar?: string | null;
    readonly identityColor: string;
    readonly defaultModel?: PiModelSelection | null;
    readonly personaSeed?: string | null;
  },
  documents: PersonaDocuments["Service"] | undefined,
  itemKey = "",
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const botId = (yield* SeedBotIds).get(itemKey) ?? BotId.make(uuidV4Unsafe());
  const conversationId = ConversationId.make(uuidV4Unsafe());
  const existingMain = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId FROM exodus_bots WHERE is_main = 1
  `;
  const isMain = existingMain.length === 0 ? 1 : 0;
  const model = input.defaultModel ?? null;

  const [botRow] = yield* sql<BotRow>`
    INSERT INTO exodus_bots (
      bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
      default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
    ) VALUES (
      ${botId}, ${input.name}, ${input.avatar ?? null}, ${input.identityColor},
      'active', NULL, ${isMain},
      ${model?.instanceId ?? null}, ${model?.model ?? null}, ${model?.effort ?? null},
      1, ${now}, ${now}
    )
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  const [conversationRow] = yield* sql`
    INSERT INTO exodus_conversations (
      conversation_id, kind, bot_id, room_id, version, created_at, updated_at
    ) VALUES (${conversationId}, 'main', ${botId}, NULL, 1, ${now}, ${now})
    RETURNING conversation_id AS conversationId, kind, bot_id AS botId,
              version, created_at AS createdAt, updated_at AS updatedAt
  `;

  const bot = yield* toBot(botRow!);
  const mainConversation = yield* decodeConversation(conversationRow).pipe(Effect.orDie);
  const personaSeedRevision = yield* seedInitialPersonaIfPresent(
    bot.botId,
    input.personaSeed,
    documents,
  );
  return {
    result: { bot, mainConversation, personaSeedRevision },
    changes: [
      botChange(bot),
      conversationChange(mainConversation),
    ] as ReadonlyArray<DomainProjectionChange>,
  };
});

export const renameBotInTx = Effect.fn("ExodusBotStore.renameBot")(function* (input: {
  readonly botId: BotId;
  readonly name: string;
  readonly expectedVersion: EntityVersion | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* requireActiveBot(input.botId, input.expectedVersion);
  const now = DateTime.formatIso(yield* DateTime.now);
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET name = ${input.name}, version = version + 1, updated_at = ${now}
    WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  const bot = yield* toBot(row!);
  return { bot, changes: [botChange(bot)] as ReadonlyArray<DomainProjectionChange> };
});

export const updateBotAvatarInTx = Effect.fn("ExodusBotStore.updateAvatar")(function* (input: {
  readonly botId: BotId;
  readonly avatar: string | null;
  readonly expectedVersion: EntityVersion | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* requireActiveBot(input.botId, input.expectedVersion);
  const now = DateTime.formatIso(yield* DateTime.now);
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET avatar = ${input.avatar}, version = version + 1, updated_at = ${now}
    WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  const bot = yield* toBot(row!);
  return { bot, changes: [botChange(bot)] as ReadonlyArray<DomainProjectionChange> };
});

export const updateBotDefaultModelInTx = Effect.fn("ExodusBotStore.updateDefaultModel")(
  function* (input: {
    readonly botId: BotId;
    readonly defaultModel: PiModelSelection | null;
    readonly expectedVersion: EntityVersion | null;
  }) {
    const sql = yield* SqlClient.SqlClient;
    yield* requireActiveBot(input.botId, input.expectedVersion);
    const now = DateTime.formatIso(yield* DateTime.now);
    const model = input.defaultModel;
    const [row] = yield* sql<BotRow>`
      UPDATE exodus_bots
      SET default_provider_instance_id = ${model?.instanceId ?? null},
          default_model = ${model?.model ?? null},
          default_effort = ${model?.effort ?? null},
          version = version + 1,
          updated_at = ${now}
      WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
      RETURNING ${sql.unsafe(BOT_COLUMNS)}
    `;
    const bot = yield* toBot(row!);
    return { bot, changes: [botChange(bot)] as ReadonlyArray<DomainProjectionChange> };
  },
);

export const setMainBotInTx = Effect.fn("ExodusBotStore.setMainBot")(function* (input: {
  readonly botId: BotId;
  readonly expectedVersion: EntityVersion | null;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* requireActiveBot(input.botId, input.expectedVersion);
  const target = yield* readBotById(input.botId);
  if (target === undefined || target.lifecycle !== "active") {
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  }
  if (target.isMain) {
    return {
      result: { mainBot: target, demotedBot: null },
      changes: [] as ReadonlyArray<DomainProjectionChange>,
    };
  }
  const now = DateTime.formatIso(yield* DateTime.now);
  const demotedRows = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET is_main = 0, version = version + 1, updated_at = ${now}
    WHERE is_main = 1
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  const [promotedRow] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET is_main = 1, version = version + 1, updated_at = ${now}
    WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  if (promotedRow === undefined) {
    return yield* Effect.fail({ _tag: "target_invalidated" as const });
  }
  const demotedBot = demotedRows[0] === undefined ? null : yield* toBot(demotedRows[0]);
  const mainBot = yield* toBot(promotedRow);
  const changes =
    demotedBot === null ? [botChange(mainBot)] : [botChange(demotedBot), botChange(mainBot)];
  return { result: { mainBot, demotedBot }, changes };
});
