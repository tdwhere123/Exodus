import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  normalizeBotLook,
  botAppearanceKey,
  botLookOptions,
  formatBotLook,
  parseBotLook,
  type SetBotVoiceProfilePayload,
} from "@exodus/contracts/bot";
import { BotVoiceProfile } from "@exodus/contracts/protocol/identity";
import {
  Bot,
  BotId,
  Conversation,
  ConversationId,
  type EntityVersion,
  type PiModelSelection,
} from "@exodus/contracts/protocol/identity";
import type { DomainProjectionChange } from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import { requireActiveBot } from "../../protocol/command/CommandPreconditions.ts";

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
  readonly voiceProfileJson: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const decodeVoiceProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(BotVoiceProfile));
const decodeConversation = Schema.decodeUnknownEffect(Conversation);

const botChange = (value: Bot): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "bot", value },
});

const conversationChange = (value: Conversation): DomainProjectionChange => ({
  kind: "upsert",
  entity: { entity: "conversation", value },
});

// Invalid JSON fails the read. It must not look like a bot with no voice.
const toBot = Effect.fn("ExodusBotStore.toBot")(function* ({
  isMain,
  instanceId,
  model,
  effort,
  voiceProfileJson,
  ...row
}: BotRow) {
  const voiceProfile =
    voiceProfileJson === null ? undefined : yield* decodeVoiceProfile(voiceProfileJson);
  return yield* decodeBot({
    ...row,
    isMain: isMain === 1,
    defaultModel: instanceId === null ? null : { instanceId, model, effort },
    ...(voiceProfile === undefined ? {} : { voiceProfile }),
  });
}, Effect.orDie);

const BOT_COLUMNS = `
  bot_id AS botId, name, avatar, identity_color AS identityColor, lifecycle,
  deletion_barrier_at AS deletionBarrierAt, is_main AS isMain,
  default_provider_instance_id AS instanceId, default_model AS model, default_effort AS effort,
  voice_profile_json AS voiceProfileJson,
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

// Only an omitted batch choice may be replaced. Try all original portraits
// before introducing a variant, retaining the deterministic batch offset.
function freeBatchPortrait(start: number, occupied: ReadonlySet<string>) {
  const ids = BUILT_IN_BOT_PORTRAIT_IDS;
  const styles = ids
    .flatMap((_, i) => {
      const look = normalizeBotLook(parseBotLook(ids[(Math.max(start, 0) + i) % ids.length])!);
      const options = botLookOptions(look);
      return [look.outfit, ...options.outfits.filter((outfit) => outfit !== look.outfit)].map(
        (outfit, order) => ({ look: { ...look, outfit }, order }),
      );
    })
    .sort((a, b) => a.order - b.order);
  // Offer only colors and shapes that the authored catalog actually supports.
  for (const skin of [0, 1, 2])
    for (const hairColor of [0, 1, 2, 3])
      for (const color of [0, 5, 7, 8, 11, 12]) {
        for (const { look } of styles) {
          const options = botLookOptions(look);
          if (
            !options.skins.includes(skin) ||
            !options.hairColors.includes(hairColor) ||
            !options.colors.includes(color)
          )
            continue;
          const candidate = formatBotLook({ ...look, color, hairColor, skin });
          if (!occupied.has(botAppearanceKey(candidate)!)) return candidate;
        }
      }
  return null;
}

// All callers perform the read and the corresponding write inside one SQLite
// transaction. Archived/deleted portraits remain part of history but are free.
export const availableBotAvatarInTx = Effect.fn("ExodusBotStore.availableAvatar")(function* (
  avatar: string | null | undefined,
  options: { readonly botId?: BotId; readonly batchDefault?: boolean } = {},
) {
  const look = parseBotLook(avatar);
  if (look === null) {
    if (avatar && /^look\d+:/i.test(avatar.trimStart())) {
      return yield* Effect.fail({
        _tag: "configuration_unavailable" as const,
        message: "Invalid built-in Bot portrait configuration.",
      });
    }
    return avatar ?? null;
  }
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly avatar: string }>`
    SELECT avatar FROM exodus_bots
    WHERE lifecycle = 'active' AND deletion_barrier_at IS NULL
      AND bot_id IS NOT ${options.botId ?? null}
      AND avatar IS NOT NULL AND avatar NOT LIKE 'data:%'
  `;
  const occupied = new Set(
    rows.map(({ avatar }) => botAppearanceKey(avatar)).filter((key) => key !== null),
  );
  if (!occupied.has(botAppearanceKey(avatar)!)) return formatBotLook(look);
  if (options.batchDefault) {
    const next = freeBatchPortrait(
      BUILT_IN_BOT_PORTRAIT_IDS.findIndex((id) => id === look.id),
      occupied,
    );
    if (next !== null) return next;
  }
  return yield* Effect.fail({
    _tag: "configuration_unavailable" as const,
    message: "This Bot portrait is already in use.",
  });
});

export const createBotInTx = Effect.fn("ExodusBotStore.createBot")(function* (
  input: {
    readonly name: string;
    readonly avatar?: string | null;
    readonly identityColor: string;
    readonly defaultModel?: PiModelSelection | null;
  },
  options: { readonly batchDefault?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const botId = BotId.make(uuidV4Unsafe());
  const conversationId = ConversationId.make(uuidV4Unsafe());
  const existingMain = yield* sql<{ readonly botId: string }>`
    SELECT bot_id AS botId FROM exodus_bots WHERE is_main = 1
  `;
  const isMain = existingMain.length === 0 ? 1 : 0;
  const model = input.defaultModel ?? null;
  const avatar = yield* availableBotAvatarInTx(input.avatar, options);

  const [botRow] = yield* sql<BotRow>`
    INSERT INTO exodus_bots (
      bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
      default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
    ) VALUES (
      ${botId}, ${input.name}, ${avatar}, ${input.identityColor},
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
  return {
    result: { bot, mainConversation, personaSeedRevision: null },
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
  const avatar = yield* availableBotAvatarInTx(input.avatar, { botId: input.botId });
  const now = DateTime.formatIso(yield* DateTime.now);
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET avatar = ${avatar}, version = version + 1, updated_at = ${now}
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

const encodeVoiceProfile = Schema.encodeEffect(Schema.fromJsonString(BotVoiceProfile));

export const setBotVoiceProfileInTx = Effect.fn("ExodusBotStore.setVoiceProfile")(function* (
  input: SetBotVoiceProfilePayload & { readonly expectedVersion: EntityVersion | null },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* requireActiveBot(input.botId, input.expectedVersion);
  const now = DateTime.formatIso(yield* DateTime.now);
  const voiceProfileJson =
    input.voiceProfile === null
      ? null
      : yield* encodeVoiceProfile(input.voiceProfile).pipe(Effect.orDie);
  const [row] = yield* sql<BotRow>`
    UPDATE exodus_bots
    SET voice_profile_json = ${voiceProfileJson}, version = version + 1, updated_at = ${now}
    WHERE bot_id = ${input.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL
    RETURNING ${sql.unsafe(BOT_COLUMNS)}
  `;
  const bot = yield* toBot(row!);
  return { bot, changes: [botChange(bot)] as ReadonlyArray<DomainProjectionChange> };
});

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
