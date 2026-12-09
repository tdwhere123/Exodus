import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createBotInTx,
  readBotById,
  setBotVoiceProfileInTx,
} from "../../../src/bot/identity/botStore.ts";
import { readRuntimeBotVoiceProfile } from "../../../src/composition/runtime/speech/ttsProfiles.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";

const profile = { provider: "system" as const, voiceId: "local", rate: 1, autoSpeak: false };

it.effect("stores a voice profile on one bot and leaves persona documents untouched", () =>
  Effect.gen(function* () {
    yield* runMigrations();
    const sql = yield* SqlClient.SqlClient;
    const first = yield* createBotInTx({ name: "Ada", identityColor: "sage" }, undefined);
    const second = yield* createBotInTx({ name: "Bea", identityColor: "iris" }, undefined);
    const [before] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM exodus_persona_versions
    `;
    const updated = yield* setBotVoiceProfileInTx({
      botId: first.result.bot.botId,
      voiceProfile: profile,
      expectedVersion: first.result.bot.version,
    });
    assert.deepEqual(updated.bot.voiceProfile, profile);
    assert.deepEqual(yield* readRuntimeBotVoiceProfile(first.result.bot.botId), profile);
    assert.equal(yield* readRuntimeBotVoiceProfile(second.result.bot.botId), undefined);
    assert.equal(updated.bot.version, first.result.bot.version + 1);
    const other = yield* readBotById(second.result.bot.botId);
    assert.equal(other?.voiceProfile, undefined);
    const [after] = yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM exodus_persona_versions
    `;
    assert.equal(after?.count, before?.count);

    yield* sql`
      UPDATE exodus_bots SET voice_profile_json = ${"{"}
      WHERE bot_id = ${first.result.bot.botId}
    `;
    assert.isTrue(Exit.isFailure(yield* Effect.exit(readBotById(first.result.bot.botId))));
    assert.isTrue(
      Exit.isFailure(yield* Effect.exit(readRuntimeBotVoiceProfile(first.result.bot.botId))),
    );
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
