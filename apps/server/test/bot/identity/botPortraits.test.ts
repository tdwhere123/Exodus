import { expect, it } from "@effect/vitest";
import {
  BUILT_IN_BOT_PORTRAIT_IDS,
  botLookKey,
  formatBotLook,
  normalizeBotLook,
  parseBotLook,
} from "@exodus/contracts/bot";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { createBotInTx } from "../../../src/bot/identity/botStore.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";

it.effect("uses each original portrait before creating distinct batch variants", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    const create = (avatar: string, batchDefault = false) =>
      sql.withTransaction(
        createBotInTx({ name: "Bot", identityColor: "sage", avatar }, { batchDefault }),
      );
    // Exhaust the four original colour rounds that used to lead into retired outfits.
    const count = BUILT_IN_BOT_PORTRAIT_IDS.length * 5;
    const bots = yield* Effect.forEach(Array.from({ length: count }), () => create("xi", true));
    const keys = bots.map(({ result }) => botLookKey(result.bot.avatar));
    expect(new Set(keys.slice(0, BUILT_IN_BOT_PORTRAIT_IDS.length))).toEqual(
      new Set(BUILT_IN_BOT_PORTRAIT_IDS),
    );
    expect(keys).not.toContain(null);
    expect(new Set(keys).size).toBe(count);
    for (const key of keys) {
      const look = parseBotLook(key)!;
      expect(normalizeBotLook(look).outfit).toBeGreaterThanOrEqual(19);
    }
    expect(new Set(keys.map((key) => normalizeBotLook(parseBotLook(key)!).outfit))).toEqual(
      new Set([19, 20, 21, 22, 23]),
    );
    expect(yield* Effect.flip(create("xi"))).toMatchObject({ _tag: "configuration_unavailable" });
    expect(yield* Effect.flip(create("look1:xi:0000009"))).toMatchObject({
      _tag: "configuration_unavailable",
    });
    const legacy = "look2:mira:100g0730220";
    const legacyBot = (yield* create(legacy)).result.bot;
    expect(legacyBot.avatar).toBe(legacy);
    const equivalent = formatBotLook(normalizeBotLook(parseBotLook(legacy)!));
    expect(yield* Effect.flip(create(equivalent))).toMatchObject({
      _tag: "configuration_unavailable",
    });
    const custom = (yield* create("portrait.png")).result.bot;
    expect((yield* create("portrait.png")).result.bot.avatar).toBe(custom.avatar);
    const deleted = bots[1]!.result.bot;
    yield* sql`
      UPDATE exodus_bots SET lifecycle = 'deleting', deletion_barrier_at = ${deleted.createdAt}
      WHERE bot_id = ${deleted.botId}
    `;
    expect((yield* create(deleted.avatar!)).result.bot.avatar).toBe(deleted.avatar);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
