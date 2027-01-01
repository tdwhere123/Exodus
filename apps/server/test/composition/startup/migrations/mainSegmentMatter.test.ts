import { assert, it } from "@effect/vitest";
import { BindingId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  migrationManifest,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
import {
  botId,
  insertBinding,
  mainCaller,
  otherCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedOtherBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../../access/session/Authorization.testkit.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const matterId = "matter:existing";
const workSnapshotId = "snapshot:existing-delegation";
const scopedBindingId = BindingId.make("binding:main-scoped");
const scopedThreadId = ThreadId.make("thread:main-scoped");

const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ migration_id, name }) => [migration_id, name] as const);
});

const readBindingIdentity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly binding_id: string;
    readonly conversation_id: string | null;
    readonly bot_id: string;
    readonly kind: string;
    readonly generation: number;
    readonly project_id: string | null;
    readonly cwd: string;
    readonly thread_id: string;
    readonly status: string;
    readonly version: number;
    readonly created_at: string;
    readonly updated_at: string;
    readonly environment_id: string;
  }>`
    SELECT binding_id, conversation_id, bot_id, kind, generation, project_id, cwd, thread_id,
      status, version, created_at, updated_at, environment_id
    FROM exodus_execution_bindings
    ORDER BY binding_id
  `;
});

const seedExistingMainAndMatter = Effect.fn("MainSegmentMatterTest.seedExisting")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations({ toMigrationInclusive: 15 });
  yield* seedMainBot();
  yield* seedOtherBot();
  yield* seedRoomMember();
  yield* seedWorker();
  yield* sql`
    INSERT INTO exodus_matters (matter_id, version, status, draft_json, updated_at)
    VALUES (${matterId}, 1, 'active', '{}', '2026-12-01T00:00:00.000Z')
  `;
  // A recorded work request must not assign historical Main segments to that matter.
  yield* sql`
    INSERT INTO exodus_matter_work_requests (snapshot_id, matter_id, matter_version, basis_json)
    VALUES (${workSnapshotId}, ${matterId}, 1, '{}')
  `;
  return sql;
});

it.effect(
  "upgrades v15 bot_main bindings to daily chat without attributing an existing work request, then is a no-op on restart",
  () =>
    Effect.gen(function* () {
      const sql = yield* seedExistingMainAndMatter();
      assert.deepStrictEqual(yield* readHistory, migrationManifest.slice(0, 15));
      assert.isFalse(
        (yield* sql<{ name: string }>`PRAGMA table_info(exodus_execution_bindings)`).some(
          (column) => column.name === "matter_id",
        ),
      );
      const before = yield* readBindingIdentity;
      const workBefore = [
        {
          snapshot_id: workSnapshotId,
          matter_id: matterId,
          matter_version: 1,
          invalidated: 0,
          work_item_id: null,
        },
      ];
      assert.deepStrictEqual(
        yield* sql`
          SELECT snapshot_id, matter_id, matter_version, invalidated, work_item_id
          FROM exodus_matter_work_requests
        `,
        workBefore,
      );
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 15 }), []);

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 16 }), [
        [16, "MainSegmentMatter"],
      ]);
      assert.deepStrictEqual(yield* readBindingIdentity, before);
      assert.deepStrictEqual(
        yield* sql`
          SELECT binding_id, kind, matter_id FROM exodus_execution_bindings ORDER BY binding_id
        `,
        [
          { binding_id: mainCaller.bindingId, kind: "bot_main", matter_id: null },
          { binding_id: otherCaller.bindingId, kind: "bot_main", matter_id: null },
          { binding_id: roomCaller.bindingId, kind: "room_member", matter_id: null },
          { binding_id: workerCaller.bindingId, kind: "ephemeral_worker", matter_id: null },
        ],
      );
      assert.deepStrictEqual(
        yield* sql`
          SELECT snapshot_id, matter_id, matter_version, invalidated, work_item_id
          FROM exodus_matter_work_requests
        `,
        workBefore,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_schema WHERE name = 'exodus_main_segment_by_matter'`,
        [{ name: "exodus_main_segment_by_matter" }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);

      const upgraded = yield* sql`SELECT * FROM exodus_execution_bindings ORDER BY binding_id`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 16 }), []);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 17 }), [
        [17, "ObservationEventReads"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT * FROM exodus_observation_event_reads`, []);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 18 }), [
        [18, "WorkflowStartReceipts"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT * FROM workflow_start_receipts`, []);
      yield* sql`
        INSERT INTO exodus_handoff_evidence (
          handoff_id, conversation_id, target_binding_id, reason, created_at, excluded_sources_json
        ) VALUES (
          'pending', ${mainCaller.conversationId}, ${mainCaller.bindingId},
          'project_switch_resume', '2026-12-01T00:00:00.000Z',
          '[{"reason":"deleted","plan":{"priorAdmissions":["queued"]}}]'
        )
      `;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 19 }), [
        [19, "HandoffAdmission"],
      ]);
      assert.deepStrictEqual(
        yield* sql`
          SELECT target_snapshot_id, excluded_sources_json,
                 json_extract(plan_json, '$.priorAdmissions[0]') AS prior
          FROM exodus_handoff_evidence WHERE handoff_id = 'pending'
        `,
        [
          {
            target_snapshot_id: null,
            excluded_sources_json: '[{"reason":"deleted"}]',
            prior: "queued",
          },
        ],
      );
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 20 }), [
        [20, "MainContextTransfer"],
      ]);
      assert.deepStrictEqual(yield* sql`SELECT * FROM exodus_main_context_transfers`, []);
      assert.deepStrictEqual(yield* runMigrations(), [
        [21, "RetireReservePortraits"],
        [22, "MatterMainManager"],
        [23, "MainNextMatterFocus"],
        [24, "UserProfile"],
        [25, "ObservationClaimClock"],
        [26, "FormalDeliveryText"],
        [27, "PairingCredentialDigest"],
        [28, "PersonalReadFolders"],
        [29, "ReviewedWorkflowRemoteScope"],
        [30, "FileTaskReviews"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT manager_bot_id FROM exodus_matters WHERE matter_id=${matterId}`,
        [{ manager_bot_id: null }],
      );

      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, [...migrationManifest]);
      assert.deepStrictEqual(
        yield* sql`SELECT * FROM exodus_execution_bindings ORDER BY binding_id`,
        upgraded,
      );
    }).pipe(Effect.provide(sqlite)),
);

it.effect(
  "rejects matter_id on non-bot_main bindings and missing matters after upgrade, while existing rows keep daily identity",
  () =>
    Effect.gen(function* () {
      const sql = yield* seedExistingMainAndMatter();
      const before = yield* readBindingIdentity;
      yield* runMigrations({ toMigrationInclusive: 16 });
      yield* sql`PRAGMA foreign_keys = ON`;

      yield* Effect.flip(
        sql`
          UPDATE exodus_execution_bindings SET matter_id = ${matterId}
          WHERE binding_id = ${roomCaller.bindingId}
        `,
      );
      yield* Effect.flip(
        sql`
          UPDATE exodus_execution_bindings SET matter_id = ${matterId}
          WHERE binding_id = ${workerCaller.bindingId}
        `,
      );
      yield* Effect.flip(
        sql`
          UPDATE exodus_execution_bindings SET matter_id = 'matter:missing'
          WHERE binding_id = ${mainCaller.bindingId}
        `,
      );

      yield* insertBinding({
        bindingId: scopedBindingId,
        conversationId: mainCaller.conversationId,
        botId,
        kind: "bot_main",
        generation: 2,
        projectId: projectA,
        threadId: scopedThreadId,
      });
      yield* sql`
        UPDATE exodus_execution_bindings SET matter_id = ${matterId}
        WHERE binding_id = ${scopedBindingId}
      `;

      assert.deepStrictEqual(
        (yield* readBindingIdentity).filter((row) => row.binding_id !== scopedBindingId),
        before,
      );
      assert.deepStrictEqual(
        yield* sql`
          SELECT binding_id, matter_id FROM exodus_execution_bindings ORDER BY binding_id
        `,
        [
          { binding_id: mainCaller.bindingId, matter_id: null },
          { binding_id: scopedBindingId, matter_id: matterId },
          { binding_id: otherCaller.bindingId, matter_id: null },
          { binding_id: roomCaller.bindingId, matter_id: null },
          { binding_id: workerCaller.bindingId, matter_id: null },
        ],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
);
