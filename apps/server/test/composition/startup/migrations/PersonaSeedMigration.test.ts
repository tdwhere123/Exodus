import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { writePersonaBlob } from "../../../../src/bot/persona/storage/PersonaBlobs.ts";
import {
  blobRelativePath,
  personaRootFromStateDir,
  preparePersonaBody,
  sha256Hex,
} from "../../../../src/bot/persona/storage/PersonaFiles.ts";
import { runMigrations } from "../../../../src/composition/startup/migrations/Migrations.ts";

const botId = BotId.make("bot-persona-disk-fixture");
const now = "2026-12-02T00:00:00.000Z";

const openDatabase =
  (filename: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(Effect.provide(NodeSqliteClient.layer({ filename })));

const createLegacyBot = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations({ toMigrationInclusive: 19 });
  yield* sql`
    INSERT INTO exodus_bots (
      bot_id, name, identity_color, lifecycle, version, created_at, updated_at
    ) VALUES (${botId}, 'Fixture', 'sage', 'active', 1, ${now}, ${now})
  `;
});

const readSeed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [seed] = yield* sql<{ digest: string; relativePath: string; currentRevision: number }>`
    SELECT v.digest, v.relative_path AS relativePath, p.current_revision AS currentRevision
    FROM exodus_persona_versions v
    JOIN exodus_persona_pointers p USING (owner_kind, owner_id, document_kind)
    WHERE v.owner_kind = 'bot' AND v.owner_id = ${botId}
      AND v.document_kind = 'self_habits' AND v.revision = 1
  `;
  assert.isDefined(seed);
  return seed;
});

const assertLegacyDatabaseUnchanged = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  assert.deepStrictEqual(yield* sql`SELECT max(migration_id) AS id FROM effect_sql_migrations`, [
    { id: 19 },
  ]);
  assert.isEmpty(yield* sql`SELECT 1 FROM exodus_persona_versions WHERE owner_id = ${botId}`);
  assert.isEmpty(yield* sql`SELECT 1 FROM exodus_persona_pointers WHERE owner_id = ${botId}`);
});

it.layer(NodeServices.layer)("persona seed migration on disk", (it) => {
  it.effect(
    "rolls back a missing or unwritable blob store and seeds the old database on retry",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped();
        const database = openDatabase(path.join(stateDir, "statev2.sqlite"));
        const personaDir = personaRootFromStateDir(path, stateDir);
        yield* database(createLegacyBot);

        const missingConfig = yield* database(Effect.flip(runMigrations()));
        assert.include(String(missingConfig.cause), "requires a writable persona state directory");
        yield* database(assertLegacyDatabaseUnchanged);

        yield* fs.writeFileString(personaDir, "blocked");
        const unwritable = yield* database(
          Effect.flip(runMigrations({ personaSeedStateDir: stateDir })),
        );
        assert.include(unwritable.message, "20_PersonaSelfHabitsSeed");
        yield* database(assertLegacyDatabaseUnchanged);
        yield* fs.remove(personaDir);

        assert.deepStrictEqual(yield* database(runMigrations({ personaSeedStateDir: stateDir })), [
          [20, "PersonaSelfHabitsSeed"],
          [21, "PersonaSelfHabitsBackfill"],
          [22, "PersonaSelfHabitsSeedBlobs"],
          [23, "AutomationResumeFactSequence"],
          [24, "SourceChangeSequence"],
          [25, "SpaceLayoutAndDraftProposals"],
          [26, "DraftProposalApplyClaim"],
          [27, "WorkOriginConfirmation"],
          [28, "ExternalAccounts"],
          [29, "HostGrantsAndBindingEnvironment"],
          [30, "WorkOriginNoticeReceipts"],
          [31, "VoiceProfileAndUsageLedger"],
          [32, "RemoteWorkerPlacement"],
          [33, "CalendarCheckpoints"],
          [34, "ExternalAccountAuthModes"],
          [35, "RemoteWorkerAcceptClaims"],
          [36, "InboundPeerSessionAttestation"],
          [37, "InboundPeerWorkerGrants"],
        ]);
        const seed = yield* database(readSeed);
        assert.equal(seed.currentRevision, 1);
        assert.equal(
          sha256Hex(yield* fs.readFile(path.join(personaDir, seed.relativePath))),
          seed.digest,
        );
      }),
  );

  it.effect(
    "recovers an absent 021 seed blob and preserves the bot's current custom revision",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stateDir = yield* fs.makeTempDirectoryScoped();
        const database = openDatabase(path.join(stateDir, "statev2.sqlite"));
        const root = personaRootFromStateDir(path, stateDir);
        yield* database(createLegacyBot);
        yield* database(runMigrations({ toMigrationInclusive: 21, personaSeedStateDir: stateDir }));
        const seed = yield* database(readSeed);
        const seedPath = path.join(root, seed.relativePath);
        const originalSeed = yield* fs.readFileString(seedPath);
        yield* fs.remove(seedPath);

        const body = yield* preparePersonaBody("Keep the custom habits intact.");
        const relativePath = blobRelativePath({ kind: "bot", botId }, "self_habits", body.digest);
        yield* writePersonaBlob({
          ...body,
          files: { root, path },
          relativePath,
          documentKind: "self_habits",
        });
        yield* database(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`
            INSERT INTO exodus_persona_versions (
              owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
              relative_path, created_at, trigger_source, source_ref, previous_revision
            ) VALUES (
              'bot', ${botId}, 'self_habits', 2, ${body.digest}, ${body.byteLength},
              ${body.charLength}, ${relativePath}, ${now}, 'bot_self_habits', NULL, 1
            )
          `;
            yield* sql`UPDATE exodus_persona_pointers SET current_revision = 2
            WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = 'self_habits'`;
          }),
        );

        const missingConfig = yield* database(Effect.flip(runMigrations()));
        assert.include(String(missingConfig.cause), "requires a writable persona state directory");
        assert.isFalse(yield* fs.exists(seedPath));
        assert.deepStrictEqual(yield* database(runMigrations({ personaSeedStateDir: stateDir })), [
          [22, "PersonaSelfHabitsSeedBlobs"],
          [23, "AutomationResumeFactSequence"],
          [24, "SourceChangeSequence"],
          [25, "SpaceLayoutAndDraftProposals"],
          [26, "DraftProposalApplyClaim"],
          [27, "WorkOriginConfirmation"],
          [28, "ExternalAccounts"],
          [29, "HostGrantsAndBindingEnvironment"],
          [30, "WorkOriginNoticeReceipts"],
          [31, "VoiceProfileAndUsageLedger"],
          [32, "RemoteWorkerPlacement"],
          [33, "CalendarCheckpoints"],
          [34, "ExternalAccountAuthModes"],
          [35, "RemoteWorkerAcceptClaims"],
          [36, "InboundPeerSessionAttestation"],
          [37, "InboundPeerWorkerGrants"],
        ]);
        assert.equal(yield* fs.readFileString(seedPath), originalSeed);
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), body.content);
        assert.deepStrictEqual(yield* database(readSeed), { ...seed, currentRevision: 2 });
        assert.deepStrictEqual(yield* database(runMigrations()), []);
      }),
  );
});
