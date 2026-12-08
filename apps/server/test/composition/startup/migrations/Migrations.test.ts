import { assert, describe, it } from "@effect/vitest";
import {
  EntityVersion,
  ObservationSubscriptionId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { ObservationTruthQuery } from "@exodus/observation-core/feed";
import { ObservationFactSink } from "@exodus/observation-core/sink";
import { BUILTIN_OBSERVATION_SOURCE_KINDS } from "@exodus/observation-core/source";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { PERSONA_DIRECTORY } from "../../../../src/bot/persona/storage/PersonaFiles.ts";
import {
  DraftProposalApplyClaim,
  SourceChangeSequence,
  SpaceLayoutAndDraftProposals,
} from "./closeoutLineageMigrations.ts";
import WorkOriginConfirmation from "../../../../src/composition/startup/migrations/engine/027_WorkOriginConfirmation.ts";
import ExternalAccounts from "../../../../src/composition/startup/migrations/access/028_ExternalAccounts.ts";
import {
  BUILD_MIGRATION_HEAD,
  hasPendingMigrations,
  migrationEntries,
  migrationHistoryConflicts,
  migrationManifest,
  pendingMigrationIds,
  runMigrationEntries,
  runMigrations,
} from "../../../../src/composition/startup/migrations/Migrations.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../../../../src/host/connection/service/launcher/serviceProtocol.ts";
import { runServicePreflight } from "../../../../src/host/connection/service/preflight/servicePreflight.ts";
import { externalAccountProviderRepairPending } from "../../../../src/platform/sqlite/databaseMigrationHead.ts";
import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import { batch, ledger } from "../../../observation/truth/observationLedger.testkit.ts";
import preSquashSchema from "../../../testkit/sqlite/pre-squash-sqlite-schema.json" with { type: "json" };

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const observationLedger = ledger.pipe(Layer.provideMerge(sqlite));
const observationScope = {
  subscriptionId: ObservationSubscriptionId.make("sub"),
  sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.webhook,
};

interface SchemaEntry {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}

// Tokenize DDL so reflow does not obscure changes to SQL expressions or quoted strings.
const normalizeSchema = (rows: ReadonlyArray<SchemaEntry>) =>
  rows.map((entry) => ({
    ...entry,
    sql:
      entry.sql
        ?.match(
          /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|->>|->|<>|!=|==|>=|<=|\|\||[^\s]/g,
        )
        ?.join(" ") ?? null,
  }));

// The observation migration tests cover the deliberately revised tables and their new indexes.
const revisedObservationTables = new Set([
  "exodus_observation_baselines",
  "exodus_observation_changes",
  "exodus_observation_consumer_cursors",
  "exodus_observation_coverage_intervals",
  "exodus_observation_cursors",
  "exodus_observation_deliveries",
  "exodus_observation_entities",
  "exodus_observation_events",
  "exodus_observation_subscriptions",
]);

const revisedWorkerDispatchTables = new Set([
  "exodus_work_items",
  "exodus_work_attempts",
  "exodus_source_refs",
  "exodus_observation_rules",
  "exodus_project_grant_requests",
  "exodus_automation_reports",
  "exodus_work_origin_confirmations",
  "exodus_host_grant_requests",
  "exodus_fork_remote_focus",
  "exodus_remote_worker_leases",
  "exodus_remote_worker_returns",
]);

const unchangedSchema = (rows: ReadonlyArray<SchemaEntry>) =>
  normalizeSchema(
    rows.filter(
      ({ type, name, tbl_name }) =>
        tbl_name !== "exodus_calendar_checkpoints" &&
        tbl_name !== "remote_worker_accept_claims" &&
        tbl_name !== "auth_sessions" &&
        tbl_name !== "inbound_peer_worker_grants" &&
        tbl_name !== "exodus_conversation_read_cursors" &&
        tbl_name !== "exodus_persona_versions" &&
        tbl_name !== "exodus_source_change_counter" &&
        tbl_name !== "exodus_space_layout" &&
        tbl_name !== "exodus_draft_proposals" &&
        tbl_name !== "exodus_external_accounts" &&
        tbl_name !== "exodus_execution_bindings" &&
        tbl_name !== "exodus_bot_host_grants" &&
        tbl_name !== "exodus_ssh_managed_peers" &&
        tbl_name !== "exodus_work_origin_notice_receipts" &&
        tbl_name !== "exodus_bots" &&
        tbl_name !== "exodus_usage_cost_ledger" &&
        !revisedWorkerDispatchTables.has(tbl_name) &&
        (!revisedObservationTables.has(tbl_name) ||
          (type !== "table" &&
            tbl_name !== "exodus_observation_changes" &&
            tbl_name !== "exodus_observation_baselines" &&
            tbl_name !== "exodus_observation_consumer_cursors" &&
            tbl_name !== "exodus_observation_entities" &&
            name !== "exodus_observation_events_append_change" &&
            name !== "exodus_observation_coverage_append_change")),
    ),
  );

const combinedMigrationEntries = [
  ...migrationEntries.filter(([id]) => id < 24),
  [24, "SourceChangeSequence", SourceChangeSequence] as const,
  [25, "SpaceLayoutAndDraftProposals", SpaceLayoutAndDraftProposals] as const,
  [26, "DraftProposalApplyClaim", DraftProposalApplyClaim] as const,
  ...migrationEntries.filter(([id]) => id > 26),
];
const combinedManifest = combinedMigrationEntries.map(([id, name]) => [id, name] as const);
const asRecorded = (history: ReadonlyArray<readonly [number, string]>) =>
  history.map(([id, name]) => ({ id, name }));

const readHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map(({ migration_id, name }) => [migration_id, name] as const);
});

const readSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<SchemaEntry>`
    SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name
  `;
});

const observationRuleAction = JSON.stringify({
  schemaVersion: 1,
  executorKind: "deterministic_workflow",
  toolIds: [],
  audience: { kind: "user_private" },
  subject: "Inspect observation",
  params: {},
});

const seedObservationHistory = Effect.fn("MigrationTest.seedObservationHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_subscriptions (
      subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
      owner_kind, owner_id, status, version, created_at, updated_at
    ) VALUES ('sub', 'webhook', 'target', 'credentials', 'filter', 'user_private', 'user',
      'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_cursors (
      subscription_id, cursor_value, coverage_mode, last_sync_at, version
    ) VALUES ('sub', 'cursor', 'full_catchup', ${now}, 1)
  `;
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at
    ) VALUES ('sub', 1, 0, 'full_catchup', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, revision, digest, publication_status, created_at
    ) VALUES ('source', 'user_private', 'user', 'environment_event', 'sub', 'event',
      'system', 1, 'digest', 'committed', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, summary_title, payload_json, created_at
    ) VALUES ('event', 'sub', 'upstream-id', 'source', 1, ${now}, ${now}, 'Observed', '{}', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_correlations (
      correlation_id, event_id, target_kind, target_id, created_at
    ) VALUES ('correlation', 'event', 'issue', 'issue:1', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_rules (
      rule_id, subscription_id, executor_kind, workflow_name, creator_kind, action_json,
      status, version, created_at, updated_at
    ) VALUES ('rule', 'sub', 'deterministic_workflow', 'watch', 'user', ${observationRuleAction},
      'active', 1, ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
      event_ids_json, source_refs_json, status, created_at, updated_at
    ) VALUES ('delivery', 'sub', 'rule', 1, 'deterministic_execution', 'occurrence',
      '["event"]', '[{"sourceId":"source","revision":1}]', 'pending', ${now}, ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_deliveries (
      delivery_id, subscription_id, channel, coalesce_key,
      event_ids_json, source_refs_json, status, created_at, updated_at
    ) VALUES ('view', 'sub', 'notification_view', 'upstream-id',
      '["event"]', '[{"sourceId":"source","revision":1}]', 'delivered', ${now}, ${now})
  `;
});

const prepareObservationLedgerPredecessor = Effect.fn("MigrationTest.prepareLedgerPredecessor")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    ALTER TABLE exodus_observation_cursors ADD COLUMN coverage_details_json TEXT
      CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json))
  `;
    yield* sql`
    ALTER TABLE exodus_observation_coverage_intervals ADD COLUMN coverage_details_json TEXT
      CHECK (coverage_details_json IS NULL OR json_valid(coverage_details_json))
  `;
    yield* sql`
    ALTER TABLE exodus_observation_events ADD COLUMN is_baseline INTEGER NOT NULL DEFAULT 0
      CHECK (is_baseline IN (0, 1))
  `;
    yield* sql`
    ALTER TABLE exodus_observation_events ADD COLUMN fact_details_json TEXT
      CHECK (fact_details_json IS NULL OR json_valid(fact_details_json))
  `;
    yield* sql`
    CREATE TABLE exodus_observation_entities (
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      entity_key TEXT NOT NULL CHECK (length(trim(entity_key)) > 0),
      state_json TEXT NOT NULL CHECK (json_valid(state_json)),
      source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (subscription_id, entity_key)
    ) STRICT
  `;
    yield* sql`
    CREATE TABLE exodus_observation_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      event_id TEXT UNIQUE REFERENCES exodus_observation_events(event_id),
      cursor_version INTEGER,
      interval_ordinal INTEGER,
      UNIQUE (subscription_id, cursor_version, interval_ordinal),
      FOREIGN KEY (subscription_id, cursor_version, interval_ordinal)
        REFERENCES exodus_observation_coverage_intervals(subscription_id, cursor_version, interval_ordinal),
      CHECK (
        (event_id IS NOT NULL AND cursor_version IS NULL AND interval_ordinal IS NULL)
        OR (event_id IS NULL AND cursor_version IS NOT NULL AND interval_ordinal IS NOT NULL)
      )
    ) STRICT
  `;
    yield* sql`
    CREATE INDEX exodus_observation_changes_subscription_idx
    ON exodus_observation_changes (subscription_id, sequence)
  `;
    yield* sql`
    CREATE TRIGGER exodus_observation_events_append_change
    AFTER INSERT ON exodus_observation_events
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, event_id)
      VALUES (NEW.subscription_id, NEW.event_id);
    END
  `;
    yield* sql`
    CREATE TRIGGER exodus_observation_coverage_append_change
    AFTER INSERT ON exodus_observation_coverage_intervals
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, cursor_version, interval_ordinal)
      VALUES (NEW.subscription_id, NEW.cursor_version, NEW.interval_ordinal);
    END
  `;
  },
);

const coverageDetails = '{"coverageMode":"push_stream","historyGap":null}';
const cursorDetails = '{"coverageMode":"push_stream","historyGap":null,"version":1}';
const factDetails = '{"entityKey":"issue:1","stateSnapshot":{"open":true},"correlationHints":[]}';

const seedLegacyBaseline = Effect.fn("MigrationTest.seedLegacyBaseline")(function* (
  eventId: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const sourceId = `${eventId}-source`;
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, revision, digest, publication_status, created_at
    ) VALUES (${sourceId}, 'user_private', 'user', 'environment_event', 'sub', ${eventId},
      'system', 1, 'digest', 'committed', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, summary_title, payload_json, created_at, is_baseline
    ) VALUES (${eventId}, 'sub', ${`baseline:${eventId}`}, ${sourceId}, 1, ${now}, ${now}, 'Baseline',
      json_object('baselineId', ${eventId}, 'capturedAt', ${now}, 'replacesPriorBaseline', json('false'), 'entities', json('[]')),
      ${now}, 1)
  `;
});

const seedObservationLedgerPredecessor = Effect.fn("MigrationTest.seedLedgerPredecessor")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seedObservationHistory();
    yield* sql`
    UPDATE exodus_observation_cursors
    SET coverage_mode = 'latest_snapshot', coverage_details_json = ${cursorDetails}
  `;
    yield* sql`UPDATE exodus_observation_events SET fact_details_json = ${factDetails} WHERE event_id = 'event'`;
    yield* sql`
    INSERT INTO exodus_observation_entities (
      subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
    ) VALUES ('sub', 'issue:1', '{"open":true}', 'source', 1, ${now}, ${now})
  `;
    yield* sql`UPDATE sqlite_sequence SET seq = 8 WHERE name = 'exodus_observation_changes'`;
    yield* seedLegacyBaseline("baseline");
    yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at, coverage_details_json
    ) VALUES ('sub', 1, 1, 'latest_snapshot', ${now}, ${coverageDetails})
  `;
  },
);

// The ledger predecessor predates these tables. Also exercise databases that already have them.
const seedExistingLedgerPositions = Effect.fn("MigrationTest.seedExistingLedgerPositions")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
    CREATE TABLE exodus_observation_baselines (
      event_id TEXT PRIMARY KEY REFERENCES exodus_observation_events(event_id),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1)
    ) STRICT
  `;
    yield* sql`
    CREATE TABLE exodus_observation_consumer_cursors (
      consumer_kind TEXT NOT NULL CHECK (consumer_kind IN ('automation', 'workflow', 'awareness', 'alaya')),
      consumer_id TEXT NOT NULL CHECK (length(trim(consumer_id)) > 0),
      scope_key TEXT NOT NULL CHECK (length(trim(scope_key)) > 0),
      sequence INTEGER NOT NULL REFERENCES exodus_observation_changes(sequence),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (consumer_kind, consumer_id, scope_key)
    ) STRICT
  `;
    yield* sql`INSERT INTO exodus_observation_baselines VALUES ('baseline', 'sub', 1)`;
    yield* sql`INSERT INTO exodus_observation_consumer_cursors VALUES ('workflow', 'consumer', 'scope', 9, ${now})`;
  },
);

const resetReason = "Subscription identity or credential scope changed; new baseline required";

const seedObservationRotation = Effect.fn("MigrationTest.seedObservationRotation")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_observation_subscriptions SET credential_scope_key = 'rotated', version = 2
    WHERE subscription_id = 'sub'
  `;
  yield* sql`
    UPDATE exodus_observation_cursors
    SET version = 2, cursor_value = NULL, coverage_mode = 'history_gap', gap_reason = ${resetReason},
      covered_from_at = ${now}, covered_through_at = ${now}, coverage_details_json = NULL
    WHERE subscription_id = 'sub'
  `;
  yield* sql`
    INSERT INTO exodus_observation_coverage_intervals (
      subscription_id, cursor_version, interval_ordinal, coverage_mode,
      covered_from_at, covered_through_at, gap_reason, created_at
    ) VALUES ('sub', 2, 0, 'history_gap', ${now}, ${now}, ${resetReason}, ${now})
  `;
});

const seedPostRotationFact = Effect.fn("MigrationTest.seedPostRotationFact")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const details = '{"entityKey":"issue:2","stateSnapshot":{"open":false},"correlationHints":[]}';
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, revision, digest, publication_status, created_at
    ) VALUES ('current-source', 'user_private', 'user', 'environment_event', 'sub', 'current-fact',
      'system', 1, 'digest', 'committed', ${now})
  `;
  yield* sql`
    INSERT INTO exodus_observation_events (
      event_id, subscription_id, dedupe_key, source_id, source_revision, occurred_at,
      received_at, summary_title, payload_json, created_at, fact_details_json
    ) VALUES ('current-fact', 'sub', 'current-key', 'current-source', 1, ${now}, ${now},
      'Issue snapshot', '{}', ${now}, ${details})
  `;
});

const seedStaleBaselineEntity = Effect.fn("MigrationTest.seedStaleBaselineEntity")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_observation_entities (
      subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
    ) VALUES ('sub', 'old-baseline-entity', '{"open":true}', 'baseline-source', 1, ${now}, ${now})
  `;
});

const readFreshSchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA foreign_keys = ON`;
  yield* runMigrations();
  return yield* readSchema;
}).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })));

describe("migrationHistoryConflicts", () => {
  it("accepts EngineBaseline as the recorded name of id 1", () => {
    assert.deepStrictEqual(
      migrationHistoryConflicts([
        { id: 1, name: "EngineBaseline" },
        { id: 2, name: "WorkflowsBaseline" },
        { id: 3, name: "ExodusBaseline" },
      ]),
      [],
    );
  });

  it("still rejects a different recorded name at id 1", () => {
    assert.include(
      migrationHistoryConflicts([{ id: 1, name: "OrchestrationEvents" }]).join("\n"),
      "1_EngineBaselineV2 (recorded: OrchestrationEvents)",
    );
  });
});

describe("runMigrations", () => {
  it.effect("resumes the baselines after an interrupted migration sequence", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 1 }), [
        [1, "EngineBaselineV2"],
      ]);
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 2 }), [
        [2, "WorkflowsBaseline"],
      ]);
      assert.isTrue(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations(), [
        [3, "ExodusBaseline"],
        [15, "ObservationTruthLedger"],
        [16, "ObservationLedgerHardening"],
        [17, "ObservationLedgerGenerationRepair"],
        [18, "ConversationReadCursors"],
        [19, "WorkerDispatchAndReports"],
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
      const sql = yield* SqlClient.SqlClient;
      const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(exodus_bots)`;
      assert.ok(columns.some((column) => column.name === "voice_profile_json"));
      const ledger = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE name = 'exodus_usage_cost_ledger'
      `;
      assert.equal(ledger.length, 1);
      assert.isFalse(yield* hasPendingMigrations);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("upgrades a main database to the origin confirmation table", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(
        yield* runMigrations({ toMigrationInclusive: 23 }),
        migrationManifest.filter(([id]) => id <= 23),
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
        [],
      );
      assert.deepStrictEqual(yield* runMigrations(), [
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
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
        [{ name: "exodus_work_origin_confirmations" }],
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("creates the origin confirmation table after the other lineage's 24–26", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 23 });
      yield* sql`ALTER TABLE exodus_source_refs ADD COLUMN change_seq INTEGER NOT NULL DEFAULT 0`;
      yield* sql`
        CREATE TABLE exodus_source_change_counter (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          next_seq INTEGER NOT NULL
        ) STRICT
      `;
      yield* sql`
        CREATE TABLE exodus_space_layout (
          scope_key TEXT PRIMARY KEY,
          revision INTEGER NOT NULL,
          document_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        ) STRICT
      `;
      yield* sql`
        CREATE TABLE exodus_draft_proposals (
          proposal_id TEXT PRIMARY KEY,
          status TEXT NOT NULL
        ) STRICT
      `;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES
          (24, 'SourceChangeSequence'),
          (25, 'SpaceLayoutAndDraftProposals'),
          (26, 'DraftProposalApplyClaim')
      `;
      assert.deepStrictEqual(yield* runMigrations(), [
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
      const names = yield* sql<{ name: string }>`
        SELECT name FROM sqlite_master
        WHERE name IN (
          'exodus_source_change_counter',
          'exodus_space_layout',
          'exodus_draft_proposals',
          'exodus_work_origin_confirmations'
        )
        ORDER BY name
      `;
      assert.deepStrictEqual(
        names.map((row) => row.name),
        [
          "exodus_draft_proposals",
          "exodus_source_change_counter",
          "exodus_space_layout",
          "exodus_work_origin_confirmations",
        ],
      );
    }).pipe(Effect.provide(sqlite)),
  );

  const lineageTables = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const names = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE name IN (
        'exodus_source_change_counter',
        'exodus_space_layout',
        'exodus_draft_proposals',
        'exodus_work_origin_confirmations'
      )
      ORDER BY name
    `;
    return names.map((row) => row.name);
  });

  const installPreviewOriginConfirmation = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      CREATE TABLE exodus_work_origin_confirmations (
        attempt_id TEXT PRIMARY KEY REFERENCES exodus_work_attempts(attempt_id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('unconfirmed', 'confirmed')),
        owed_at TEXT NOT NULL
      ) STRICT, WITHOUT ROWID
    `;
    yield* sql`
      INSERT INTO effect_sql_migrations (migration_id, name)
      VALUES (24, 'WorkOriginConfirmation')
    `;
  });

  it.effect("opens a database that already applied 27 with the combined 24–26 manifest", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 23 });
      yield* runMigrationEntries([[27, "WorkOriginConfirmation", WorkOriginConfirmation]]);
      assert.isTrue(yield* hasPendingMigrations);
      const recorded = asRecorded(yield* readHistory);
      assert.deepStrictEqual(migrationHistoryConflicts(recorded), []);
      assert.deepStrictEqual(
        pendingMigrationIds(recorded),
        [24, 25, 26, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37],
      );
      const confirmationSql = yield* sql<{ sql: string }>`
        SELECT sql FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'
      `;
      assert.deepStrictEqual(yield* runMigrations(), [
        [24, "SourceChangeSequence"],
        [25, "SpaceLayoutAndDraftProposals"],
        [26, "DraftProposalApplyClaim"],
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
      assert.deepStrictEqual(yield* lineageTables, [
        "exodus_draft_proposals",
        "exodus_source_change_counter",
        "exodus_space_layout",
        "exodus_work_origin_confirmations",
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_external_accounts'`,
        [{ name: "exodus_external_accounts" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT sql FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
        confirmationSql,
      );
      const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_draft_proposals)`;
      assert.isTrue(columns.some(({ name }) => name === "claim_digest"));
      const sourceColumns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_source_refs)`;
      assert.isTrue(sourceColumns.some(({ name }) => name === "change_seq"));
      const history = yield* readHistory;
      assert.deepStrictEqual(
        history.filter(([id]) => id >= 24),
        [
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
        ],
      );
      assert.isFalse(yield* hasPendingMigrations);
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "startup applies a missing 27 when 28 is already recorded, and the next startup is idle",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 23 });
        yield* runMigrationEntries([[28, "ExternalAccounts", ExternalAccounts]]);
        const recorded = asRecorded(yield* readHistory);
        assert.deepStrictEqual(migrationHistoryConflicts(recorded), []);
        assert.deepStrictEqual(
          pendingMigrationIds(recorded),
          [24, 25, 26, 27, 29, 30, 31, 32, 33, 34, 35, 36, 37],
        );
        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations(), [
          [24, "SourceChangeSequence"],
          [25, "SpaceLayoutAndDraftProposals"],
          [26, "DraftProposalApplyClaim"],
          [27, "WorkOriginConfirmation"],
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
        assert.deepStrictEqual(
          (yield* readHistory).filter(([id]) => id >= 24),
          [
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
          ],
        );
        assert.isFalse(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(pendingMigrationIds(asRecorded(yield* readHistory)), []);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("still rejects a different migration recorded at 27 when 28 is present", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 26 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (27, 'NotWorkOrigin'), (28, 'ExternalAccounts')
      `;
      assert.deepStrictEqual(migrationHistoryConflicts(asRecorded(yield* readHistory)), [
        "27_WorkOriginConfirmation (recorded: NotWorkOrigin)",
      ]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "moves a preview WorkOriginConfirmation at id 24 onto 27 before the combined manifest",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 23 });
        yield* installPreviewOriginConfirmation;
        assert.deepStrictEqual(
          migrationHistoryConflicts(asRecorded(yield* readHistory), combinedManifest),
          [],
        );
        assert.deepStrictEqual(yield* runMigrations(), [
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
        assert.deepStrictEqual(
          (yield* readHistory).filter(([id]) => id >= 24),
          [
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
          ],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
          [{ name: "exodus_work_origin_confirmations" }],
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(
          (yield* readHistory).filter(([id]) => id >= 24),
          [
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
          ],
        );
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
          [{ name: "exodus_work_origin_confirmations" }],
        );
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("opens a preview id 24 database directly with the combined manifest", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 23 });
      yield* installPreviewOriginConfirmation;
      assert.deepStrictEqual(yield* runMigrationEntries(combinedMigrationEntries), [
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
      assert.deepStrictEqual(yield* lineageTables, [
        "exodus_draft_proposals",
        "exodus_source_change_counter",
        "exodus_space_layout",
        "exodus_work_origin_confirmations",
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'exodus_work_origin_confirmations'`,
        [{ name: "exodus_work_origin_confirmations" }],
      );
      assert.deepStrictEqual(yield* runMigrationEntries(combinedMigrationEntries), []);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rejects a different migration recorded at id 24", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 23 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (24, 'NotTheOtherLineage')
      `;
      const before = yield* readHistory;
      const error = yield* Effect.flip(runMigrations());
      assert.include(error.message, "24_SourceChangeSequence (recorded: NotTheOtherLineage)");
      assert.deepStrictEqual(yield* readHistory, before);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("startup and preflight notice a copied profile missing provider URL columns", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-account-repair-" });
      const source = path.join(dir, "earlier.sqlite");
      const copy = path.join(dir, "copied.sqlite");
      const open = (filename: string) => NodeSqliteClient.layer({ filename });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = DELETE`;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations();
        yield* sql`DROP TABLE exodus_external_accounts`;
        yield* sql`
          CREATE TABLE exodus_external_accounts (
            account_id TEXT PRIMARY KEY CHECK (length(trim(account_id)) > 0),
            connector_kind TEXT NOT NULL,
            subject TEXT NOT NULL,
            scopes_json TEXT NOT NULL,
            credential_scope_key TEXT NOT NULL UNIQUE,
            status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')),
            secret_generation INTEGER NOT NULL CHECK (secret_generation >= 1),
            probe_url TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            revoked_at TEXT,
            CHECK (status <> 'revoked' OR revoked_at IS NOT NULL)
          ) STRICT
        `;
        yield* sql`
          INSERT INTO exodus_external_accounts (
            account_id, connector_kind, subject, scopes_json, credential_scope_key, status,
            secret_generation, probe_url, created_at, updated_at, revoked_at
          ) VALUES (
            'mail-old', 'mail', 'ada@example.com', '["mail.read"]', ${"a".repeat(64)},
            'pending', 1, NULL, '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', NULL
          )
        `;
        yield* sql`PRAGMA wal_checkpoint(TRUNCATE)`;
      }).pipe(Effect.provide(open(source)));
      yield* fs.copy(source, copy);

      assert.isTrue(externalAccountProviderRepairPending(copy));
      assert.deepStrictEqual(
        runServicePreflight({
          databasePath: copy,
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        }).status,
        "ready",
      );
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.isFalse(yield* hasPendingMigrations);
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(exodus_external_accounts)`;
        assert.isTrue(columns.some(({ name }) => name === "authorize_url"));
        assert.isTrue(columns.some(({ name }) => name === "token_url"));
        assert.deepStrictEqual(
          yield* sql<{ accountId: string; authorizeUrl: string | null }>`
            SELECT account_id AS accountId, authorize_url AS authorizeUrl
            FROM exodus_external_accounts
          `,
          [{ accountId: "mail-old", authorizeUrl: null }],
        );
      }).pipe(Effect.provide(open(copy)));
      assert.isFalse(externalAccountProviderRepairPending(copy));
      assert.deepStrictEqual(
        runServicePreflight({
          databasePath: copy,
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        }).status,
        "ready",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "adds durable remote accept claims to a v34 database without certifying legacy receipts",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 34 });
        yield* sql`
        INSERT INTO exodus_remote_worker_leases (
          receipt_key, workspace_strategy, workspace_path, thread_id, binding_id, phase,
          completion_wake, created_at, updated_at
        ) VALUES (
          'legacy-receipt', 'project_root', '/fixture', 'thread-legacy', 'binding-legacy',
          'unknown', 'never', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
        )
      `;
        assert.deepStrictEqual(yield* runMigrations(), [
          [35, "RemoteWorkerAcceptClaims"],
          [36, "InboundPeerSessionAttestation"],
          [37, "InboundPeerWorkerGrants"],
        ]);
        assert.deepStrictEqual(yield* sql`SELECT receipt_key FROM remote_worker_accept_claims`, []);
        assert.deepStrictEqual(
          yield* sql`SELECT receipt_key FROM exodus_remote_worker_leases WHERE receipt_key = 'legacy-receipt'`,
          [{ receipt_key: "legacy-receipt" }],
        );
        yield* sql`
        INSERT INTO remote_worker_accept_claims (
          receipt_key, peer_client_id, bot_id, project_id, project_root, payload_digest
        ) VALUES ('new-receipt', 'peer', 'bot', 'project', '/project', 'local-fixture-digest')
      `;
        assert.deepStrictEqual(
          yield* sql`SELECT rejection FROM remote_worker_accept_claims WHERE receipt_key = 'new-receipt'`,
          [{ rejection: null }],
        );
        const invalid = yield* sql`
        UPDATE remote_worker_accept_claims SET rejection = 'unknown' WHERE receipt_key = 'new-receipt'
      `.pipe(Effect.flip);
        assert.isDefined(invalid);
        yield* sql`
        UPDATE remote_worker_accept_claims SET rejection = 'denied' WHERE receipt_key = 'new-receipt'
      `;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.deepStrictEqual(
          yield* sql`SELECT rejection FROM remote_worker_accept_claims WHERE receipt_key = 'new-receipt'`,
          [{ rejection: "denied" }],
        );
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("recreates the final catalog of the surviving schema", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
      const schema = yield* readSchema;
      assert.deepStrictEqual(
        schema
          .filter(({ tbl_name }) => tbl_name === "exodus_calendar_checkpoints")
          .map(({ name }) => name),
        ["sqlite_autoindex_exodus_calendar_checkpoints_1", "exodus_calendar_checkpoints"],
      );

      assert.deepStrictEqual(
        schema
          .filter(({ tbl_name }) => tbl_name === "remote_worker_accept_claims")
          .map(({ name }) => name),
        ["sqlite_autoindex_remote_worker_accept_claims_1", "remote_worker_accept_claims"],
      );
      // The historical catalog and final DDL include automatic indexes, FTS shadow tables and the ledger.
      assert.deepStrictEqual(unchangedSchema(schema), unchangedSchema(preSquashSchema));
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(
        yield* sql`
          SELECT projection_name, schema_version, last_sequence
          FROM orchestration_v2_projection_metadata
        `,
        [{ projection_name: "thread-projections", schema_version: 1, last_sequence: 0 }],
      );

      // query_only rejects write transactions, including an unnecessary BEGIN IMMEDIATE.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
      assert.deepStrictEqual(
        yield* sql<SchemaEntry>`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`,
        schema,
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "upgrades populated observation history to the fresh catalog and backfills feed positions",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* seedObservationHistory();

        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > 3),
        );
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        assert.deepStrictEqual(yield* readSchema, yield* readFreshSchema);
        assert.deepStrictEqual(
          yield* sql`
        SELECT coalesce_key FROM exodus_observation_deliveries WHERE delivery_id = 'view'
      `,
          [{ coalesce_key: "event" }],
        );

        assert.deepStrictEqual(
          yield* sql`
        SELECT s.source_kind AS sourceKind, s.collection_generation AS subscriptionGeneration,
          e.source_id AS sourceId, e.collection_generation AS eventGeneration, c.cursor_value AS cursor,
          r.workflow_name AS workflow, d.status AS delivery, x.target_id AS correlation
        FROM exodus_observation_subscriptions s
        JOIN exodus_observation_events e USING (subscription_id)
        JOIN exodus_observation_cursors c USING (subscription_id)
        JOIN exodus_observation_rules r USING (subscription_id)
        JOIN exodus_observation_deliveries d ON d.rule_id = r.rule_id
        JOIN exodus_observation_correlations x ON x.event_id = e.event_id
      `,
          [
            {
              sourceKind: "webhook",
              subscriptionGeneration: 1,
              sourceId: "source",
              eventGeneration: 1,
              cursor: "cursor",
              workflow: "watch",
              delivery: "pending",
              correlation: "issue:1",
            },
          ],
        );
        yield* sql`
        INSERT INTO exodus_observation_coverage_intervals (
          subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at
        ) VALUES ('sub', 2, 0, 'latest_snapshot', ${now})
      `;
        assert.deepStrictEqual(
          yield* sql`
        SELECT sequence, event_id AS eventId, cursor_version AS cursorVersion
        FROM exodus_observation_changes ORDER BY sequence
      `,
          [
            { sequence: 1, eventId: "event", cursorVersion: null },
            { sequence: 2, eventId: null, cursorVersion: 1 },
            { sequence: 3, eventId: null, cursorVersion: 2 },
          ],
        );
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect.each([false, true])(
    "preserves a populated observation ledger through the upgrade (existing consumer positions: %s)",
    (hasConsumerPositions) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* prepareObservationLedgerPredecessor();
        yield* seedObservationLedgerPredecessor();
        if (hasConsumerPositions) yield* seedExistingLedgerPositions();

        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > 3),
        );
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        assert.deepStrictEqual(
          normalizeSchema(yield* readSchema),
          normalizeSchema(yield* readFreshSchema),
        );
        assert.deepStrictEqual(
          yield* sql`
          SELECT event_id, is_baseline, fact_details_json FROM exodus_observation_events ORDER BY event_id
        `,
          [
            { event_id: "baseline", is_baseline: 1, fact_details_json: null },
            { event_id: "event", is_baseline: 0, fact_details_json: factDetails },
          ],
        );
        assert.deepStrictEqual(yield* sql`SELECT * FROM exodus_observation_baselines`, [
          { event_id: "baseline", subscription_id: "sub", collection_generation: 1 },
        ]);
        assert.deepStrictEqual(yield* sql`SELECT * FROM exodus_observation_entities`, [
          {
            subscription_id: "sub",
            entity_key: "issue:1",
            state_json: '{"open":true}',
            source_id: "source",
            source_revision: 1,
            observed_at: now,
            updated_at: now,
          },
        ]);
        assert.deepStrictEqual(
          yield* sql`SELECT * FROM exodus_observation_consumer_cursors`,
          hasConsumerPositions
            ? [
                {
                  consumer_kind: "workflow",
                  consumer_id: "consumer",
                  scope_key: "scope",
                  sequence: 9,
                  updated_at: now,
                },
              ]
            : [],
        );
        assert.deepStrictEqual(
          yield* sql`
          SELECT c.coverage_details_json AS cursor, i.coverage_details_json AS interval
          FROM exodus_observation_cursors c JOIN exodus_observation_coverage_intervals i USING (subscription_id)
          WHERE i.interval_ordinal = 1
        `,
          [{ cursor: cursorDetails, interval: coverageDetails }],
        );
        yield* sql`
          INSERT INTO exodus_observation_coverage_intervals (
            subscription_id, cursor_version, interval_ordinal, coverage_mode, created_at
          ) VALUES ('sub', 2, 0, 'latest_snapshot', ${now})
        `;
        assert.deepStrictEqual(
          yield* sql`
          SELECT sequence, event_id, cursor_version, interval_ordinal FROM exodus_observation_changes ORDER BY sequence
        `,
          [
            { sequence: 1, event_id: null, cursor_version: 1, interval_ordinal: 0 },
            { sequence: 2, event_id: "event", cursor_version: null, interval_ordinal: null },
            { sequence: 9, event_id: "baseline", cursor_version: null, interval_ordinal: null },
            { sequence: 10, event_id: null, cursor_version: 1, interval_ordinal: 1 },
            { sequence: 11, event_id: null, cursor_version: 2, interval_ordinal: 0 },
          ],
        );
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("repairs the recorded ledger migration and accepts new facts", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* seedObservationHistory();
      yield* runMigrations({ toMigrationInclusive: 15 });
      // Recreate the original ledger migration's event DDL and raw notification key.
      yield* sql`ALTER TABLE exodus_observation_events DROP COLUMN producer_generation`;
      yield* sql`UPDATE exodus_observation_deliveries SET coalesce_key = 'upstream-id' WHERE delivery_id = 'view'`;
      assert.deepStrictEqual(
        yield* readHistory,
        migrationManifest.filter(([id]) => id <= 15),
      );

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 15),
      );
      assert.deepStrictEqual(
        normalizeSchema(yield* readSchema),
        normalizeSchema(yield* readFreshSchema),
      );
      const columns = yield* sql`PRAGMA table_info('exodus_observation_events')`;
      assert.deepInclude(columns, {
        cid: 14,
        name: "producer_generation",
        type: "TEXT",
        notnull: 0,
        dflt_value: null,
        pk: 0,
      });
      assert.deepStrictEqual(
        yield* sql`
        SELECT delivery_id, coalesce_key FROM exodus_observation_deliveries ORDER BY delivery_id
      `,
        [
          { delivery_id: "delivery", coalesce_key: "occurrence" },
          { delivery_id: "view", coalesce_key: "event" },
        ],
      );

      const sink = yield* ObservationFactSink;
      const receipt = yield* sink.commit(
        batch(["new-fact"], 2, observationScope),
        EntityVersion.make(1),
      );
      assert.equal(receipt.recordedCount, 1);
      assert.deepStrictEqual(
        yield* sql`
        SELECT producer_generation IS NOT NULL AS has_producer FROM exodus_observation_events
        WHERE event_id = ${receipt.recordedFacts[0]!.eventId}
      `,
        [{ has_producer: 1 }],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(observationLedger)),
  );

  it.effect.each(["from predecessor", "after the recorded ledger migration"])(
    "preserves an identity reset immediately before upgrading %s",
    (upgradePath) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* prepareObservationLedgerPredecessor();
        yield* seedObservationLedgerPredecessor();
        yield* seedObservationRotation();
        yield* runMigrations({ toMigrationInclusive: 15 });
        if (upgradePath === "after the recorded ledger migration") {
          // Simulate the prior migration leaving all generations at their defaults.
          yield* sql`ALTER TABLE exodus_observation_events DROP COLUMN producer_generation`;
          yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 1`;
          yield* sql`
            INSERT INTO exodus_observation_entities (
              subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
            ) VALUES ('sub', 'issue:1', '{"open":true}', 'source', 1, ${now}, ${now})
          `;
          assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 16 }), [
            [16, "ObservationLedgerHardening"],
          ]);
        }

        assert.deepStrictEqual(
          yield* sql`
          SELECT collection_generation FROM exodus_observation_subscriptions WHERE subscription_id = 'sub'
        `,
          [{ collection_generation: 2 }],
        );
        assert.deepStrictEqual(
          yield* sql`
          SELECT event_id, collection_generation FROM exodus_observation_events ORDER BY event_id
        `,
          [
            { event_id: "baseline", collection_generation: 1 },
            { event_id: "event", collection_generation: 1 },
          ],
        );
        assert.deepStrictEqual(
          yield* sql`
          SELECT event_id, collection_generation FROM exodus_observation_baselines
        `,
          [{ event_id: "baseline", collection_generation: 1 }],
        );

        const query = yield* ObservationTruthQuery;
        const truth = yield* query.readTruthSnapshot({
          subscriptionId: observationScope.subscriptionId,
        });
        assert.isNull(truth.baseline);
        assert.deepStrictEqual(truth.entities, []);

        yield* runMigrations();
        const sink = yield* ObservationFactSink;
        const receipt = yield* sink.commit(
          batch(["upstream-id"], 3, observationScope),
          EntityVersion.make(2),
        );
        assert.equal(receipt.recordedCount, 1);
        assert.equal(receipt.duplicateCount, 0);
        assert.deepStrictEqual(
          yield* sql`
          SELECT event_id, collection_generation FROM exodus_observation_events
          WHERE dedupe_key = 'upstream-id' ORDER BY collection_generation
        `,
          [
            { event_id: "event", collection_generation: 1 },
            { event_id: receipt.recordedFacts[0]!.eventId, collection_generation: 2 },
          ],
        );
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      }).pipe(Effect.provide(observationLedger)),
  );

  it.effect.each(["ledger upgrade", "ledger repair"] as const)(
    "counts one identity rotation when recovery and a poll carry its gap forward during %s",
    (upgradePath) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const issueScope = {
          ...observationScope,
          sourceKind: BUILTIN_OBSERVATION_SOURCE_KINDS.issue,
        };
        const recoveredAt = "2026-11-26T00:00:10.000Z";
        const polledAt = "2026-11-26T00:00:20.000Z";
        const pollDetails = JSON.stringify({
          coverageMode: "latest_snapshot",
          historyGap: { reason: resetReason, gapFromAt: now, gapThroughAt: now, detectedAt: now },
        });
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* prepareObservationLedgerPredecessor();
        yield* seedObservationLedgerPredecessor();
        yield* sql`UPDATE exodus_observation_subscriptions SET source_kind = 'issue' WHERE subscription_id = 'sub'`;
        yield* seedObservationRotation();
        yield* sql`
          INSERT INTO exodus_observation_coverage_intervals (
            subscription_id, cursor_version, interval_ordinal, coverage_mode,
            covered_from_at, covered_through_at, gap_reason, created_at
          ) VALUES ('sub', 3, 0, 'history_gap', ${now}, ${now}, ${resetReason}, ${recoveredAt})
        `;
        yield* seedPostRotationFact();
        yield* seedLegacyBaseline("replacement");
        yield* sql`
          INSERT INTO exodus_observation_coverage_intervals (
            subscription_id, cursor_version, interval_ordinal, coverage_mode,
            covered_from_at, covered_through_at, gap_reason, created_at, coverage_details_json
          ) VALUES ('sub', 4, 0, 'history_gap', ${polledAt}, ${polledAt}, ${resetReason}, ${polledAt}, ${pollDetails})
        `;
        yield* sql`
          UPDATE exodus_observation_cursors SET version = 4, last_sync_at = ${polledAt},
            cursor_value = 'poll-token', covered_from_at = ${polledAt}, covered_through_at = ${polledAt}
          WHERE subscription_id = 'sub'
        `;
        yield* runMigrations({ toMigrationInclusive: 15 });
        if (upgradePath === "ledger repair") {
          // Recreate the positions assigned when both carried intervals counted as rotations.
          yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 4 WHERE subscription_id = 'sub'`;
          yield* sql`
            UPDATE exodus_observation_events SET collection_generation = 3
            WHERE event_id IN ('current-fact', 'replacement')
          `;
          yield* sql`UPDATE exodus_observation_baselines SET collection_generation = 3 WHERE event_id = 'replacement'`;
          yield* runMigrations();
        }

        assert.deepStrictEqual(
          yield* sql`
          SELECT collection_generation FROM exodus_observation_subscriptions WHERE subscription_id = 'sub'
        `,
          [{ collection_generation: 2 }],
        );
        const truth = yield* (yield* ObservationTruthQuery).readTruthSnapshot(issueScope);
        assert.equal(truth.baseline?.baselineId, "replacement");

        const retry = batch(["current-key"], 5, issueScope);
        const receipt = yield* (yield* ObservationFactSink).commit(
          {
            ...retry,
            nextCursor: { ...retry.nextCursor, coverageMode: "latest_snapshot" },
            coverageInterval: { ...retry.coverageInterval, coverageMode: "latest_snapshot" },
          },
          EntityVersion.make(4),
        );
        assert.equal(receipt.recordedCount, 0);
        assert.equal(receipt.duplicateCount, 1);
        assert.deepStrictEqual(
          yield* sql`
          SELECT event_id, collection_generation FROM exodus_observation_events WHERE dedupe_key = 'current-key'
        `,
          [{ event_id: "current-fact", collection_generation: 2 }],
        );
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      }).pipe(Effect.provide(observationLedger)),
  );

  it.effect.each(["ledger upgrade", "ledger repair"] as const)(
    "keeps a post-rotation snapshot entity without a current baseline during %s",
    (upgradePath) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* prepareObservationLedgerPredecessor();
        yield* seedObservationLedgerPredecessor();
        yield* seedStaleBaselineEntity();
        yield* seedObservationRotation();
        yield* seedPostRotationFact();
        yield* sql`
          INSERT INTO exodus_observation_entities (
            subscription_id, entity_key, state_json, source_id, source_revision, observed_at, updated_at
          ) VALUES ('sub', 'issue:2', '{"open":false}', 'current-source', 1, ${now}, ${now})
        `;
        yield* runMigrations({ toMigrationInclusive: 15 });
        if (upgradePath === "ledger repair") {
          yield* seedStaleBaselineEntity();
          yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 1 WHERE subscription_id = 'sub'`;
          yield* runMigrations();
        }
        const truth = yield* (yield* ObservationTruthQuery).readTruthSnapshot(observationScope);
        assert.isNull(truth.baseline);
        assert.deepStrictEqual(
          truth.entities.map(({ entityKey, state, sourceRef }) => ({
            entityKey,
            state,
            sourceRef,
          })),
          [
            {
              entityKey: "issue:2",
              state: { open: false },
              sourceRef: { sourceId: SourceId.make("current-source"), revision: Revision.make(1) },
            },
          ],
        );
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      }).pipe(Effect.provide(observationLedger)),
  );

  it.effect(
    "repairs inflated generations and restores effective entities after the recorded hardening migration",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 3 });
        yield* prepareObservationLedgerPredecessor();
        yield* seedObservationLedgerPredecessor();
        yield* seedObservationRotation();
        yield* runMigrations({ toMigrationInclusive: 16 });

        const capturedAt = "2026-11-26T00:00:10.000Z";
        const olderAt = "2026-11-26T00:00:15.000Z";
        const latestAt = "2026-11-26T00:00:20.000Z";
        yield* sql`
        INSERT INTO exodus_observation_coverage_intervals (
          subscription_id, cursor_version, interval_ordinal, coverage_mode,
          covered_from_at, covered_through_at, gap_reason, created_at
        ) VALUES ('sub', 3, 0, 'history_gap', ${now}, ${now}, ${resetReason}, ${capturedAt})
      `;
        yield* sql`UPDATE exodus_observation_cursors SET version = 3, last_sync_at = ${capturedAt}`;

        const snapshot = (
          dedupeKey: string,
          entityKey: string,
          occurredAt: string,
          state: string,
        ) => ({
          dedupeKey,
          entityKey,
          occurredAt,
          stateSnapshot: state,
          summary: "Issue snapshot",
          payload: {},
        });
        const sink = yield* ObservationFactSink;
        yield* sink.commit(
          {
            ...batch([], 4, observationScope),
            facts: [snapshot("cleared", "issue:cleared", latestAt, "before replacement")],
          },
          EntityVersion.make(3),
        );
        const replacement = yield* sink.commit(
          {
            ...batch([], 5, observationScope),
            baselineSnapshot: {
              baselineId: "current",
              capturedAt,
              replacesPriorBaseline: true,
              entities: [{ entityKey: "issue:baseline", observedAt: capturedAt, state: null }],
            },
            facts: [
              snapshot("at-cutoff", "issue:blocked", capturedAt, "at cutoff"),
              snapshot("first", "issue:latest", latestAt, "first at this time"),
              snapshot("kept", "issue:kept", latestAt, "already stored"),
            ],
          },
          EntityVersion.make(4),
        );
        const later = yield* sink.commit(
          {
            ...batch([], 6, observationScope),
            facts: [
              snapshot("latest", "issue:latest", latestAt, "latest at this time"),
              snapshot("older", "issue:latest", olderAt, "older observation committed later"),
              snapshot("older-kept", "issue:kept", olderAt, "older than the surviving row"),
            ],
          },
          EntityVersion.make(5),
        );

        const query = yield* ObservationTruthQuery;
        const expected = yield* query.readTruthSnapshot(observationScope);
        assert.deepStrictEqual(
          expected.entities.map(({ entityKey, state }) => ({ entityKey, state })),
          [
            { entityKey: "issue:baseline", state: null },
            { entityKey: "issue:kept", state: "already stored" },
            { entityKey: "issue:latest", state: "latest at this time" },
          ],
        );
        const [baseline] = yield* sql<{ sourceId: string; revision: number }>`
        SELECT source_id AS sourceId, source_revision AS revision
        FROM exodus_observation_events WHERE collection_generation = 2 AND is_baseline = 1
      `;
        assert.deepStrictEqual(
          expected.entities.map(({ sourceRef }) => sourceRef),
          [
            {
              sourceId: SourceId.make(baseline!.sourceId),
              revision: Revision.make(baseline!.revision),
            },
            replacement.recordedFacts[2]!.sourceRef,
            later.recordedFacts[0]!.sourceRef,
          ],
        );

        // Recreate the stored generation assignments and entity loss from the earlier migration.
        yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 3`;
        yield* sql`UPDATE exodus_observation_events SET collection_generation = 3 WHERE collection_generation = 2`;
        yield* sql`UPDATE exodus_observation_baselines SET collection_generation = 3 WHERE collection_generation = 2`;
        yield* sql`DELETE FROM exodus_observation_entities WHERE entity_key IN ('issue:baseline', 'issue:latest')`;
        yield* seedStaleBaselineEntity();
        assert.deepStrictEqual((yield* readHistory).at(-1), [16, "ObservationLedgerHardening"]);

        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id > 16),
        );
        assert.deepStrictEqual(yield* readHistory, migrationManifest);
        assert.deepStrictEqual(
          yield* sql`
        SELECT collection_generation AS generation FROM exodus_observation_subscriptions
      `,
          [{ generation: 2 }],
        );
        assert.deepStrictEqual(
          yield* sql`
        SELECT DISTINCT event_id IN ('event', 'baseline') AS prior, collection_generation AS generation
        FROM exodus_observation_events ORDER BY prior DESC
      `,
          [
            { prior: 1, generation: 1 },
            { prior: 0, generation: 2 },
          ],
        );
        assert.deepStrictEqual(
          yield* sql`
        SELECT event_id = 'baseline' AS prior, collection_generation AS generation
        FROM exodus_observation_baselines ORDER BY generation
      `,
          [
            { prior: 1, generation: 1 },
            { prior: 0, generation: 2 },
          ],
        );
        const repaired = yield* query.readTruthSnapshot(observationScope);
        assert.deepStrictEqual(repaired.baseline, expected.baseline);
        assert.deepStrictEqual(repaired.entities, expected.entities);
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(observationLedger)),
  );

  it.effect("restores a newer snapshot after a delayed observation refills the entity", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* prepareObservationLedgerPredecessor();
      yield* seedObservationLedgerPredecessor();
      yield* seedObservationRotation();
      yield* runMigrations({ toMigrationInclusive: 16 });
      assert.deepStrictEqual((yield* readHistory).at(-1), [16, "ObservationLedgerHardening"]);

      const sink = yield* ObservationFactSink;
      const latest = {
        dedupeKey: "latest-snapshot",
        entityKey: "issue:latest",
        occurredAt: "2026-11-26T10:20:00.000Z",
        stateSnapshot: { open: false },
        summary: "Issue snapshot",
        payload: {},
      };
      const keptKey = "issue:kept";
      const original = yield* sink.commit(
        {
          ...batch([], 3, observationScope),
          facts: [latest, { ...latest, dedupeKey: "kept-snapshot", entityKey: keptKey }],
        },
        EntityVersion.make(2),
      );
      // Give the matching row a timestamp distinct from its retained fact's commit time.
      const keptUpdatedAt = "2026-11-26T10:21:00.000Z";
      yield* sql`
        UPDATE exodus_observation_entities SET updated_at = ${keptUpdatedAt}
        WHERE subscription_id = ${observationScope.subscriptionId} AND entity_key = ${keptKey}
      `;
      const query = yield* ObservationTruthQuery;
      const { entities: originalEntities } = yield* query.readTruthSnapshot(observationScope);
      assert.deepStrictEqual(
        originalEntities.find(({ entityKey }) => entityKey === latest.entityKey)?.sourceRef,
        original.recordedFacts[0]!.sourceRef,
      );
      assert.equal(
        originalEntities.find(({ entityKey }) => entityKey === keptKey)?.updatedAt,
        keptUpdatedAt,
      );

      // Recreate the entity loss while keeping the original observation event.
      yield* sql`
        DELETE FROM exodus_observation_entities
        WHERE subscription_id = ${observationScope.subscriptionId} AND entity_key = ${latest.entityKey}
      `;
      const delayed = {
        ...latest,
        dedupeKey: "delayed-snapshot",
        occurredAt: "2026-11-26T10:15:00.000Z",
        stateSnapshot: { open: true },
      };
      const delayedReceipt = yield* sink.commit(
        { ...batch([], 4, observationScope), facts: [delayed] },
        EntityVersion.make(3),
      );
      const before = yield* query.readTruthSnapshot(observationScope);
      const refilled = before.entities.find(({ entityKey }) => entityKey === delayed.entityKey);
      assert.equal(refilled?.observedAt, delayed.occurredAt);
      assert.deepStrictEqual(refilled?.state, delayed.stateSnapshot);
      assert.deepStrictEqual(refilled?.sourceRef, delayedReceipt.recordedFacts[0]!.sourceRef);

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 16),
      );
      const repaired = yield* query.readTruthSnapshot(observationScope);
      assert.deepStrictEqual(repaired.entities, originalEntities);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(observationLedger)),
  );

  it.effect("removes a delayed snapshot admitted while the replacement baseline was hidden", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* prepareObservationLedgerPredecessor();
      yield* seedObservationLedgerPredecessor();
      yield* seedObservationRotation();
      yield* runMigrations({ toMigrationInclusive: 16 });
      assert.deepStrictEqual((yield* readHistory).at(-1), [16, "ObservationLedgerHardening"]);

      const sink = yield* ObservationFactSink;
      const capturedAt = "2026-11-26T10:20:00.000Z";
      const replacement = {
        baselineId: "replacement",
        capturedAt,
        replacesPriorBaseline: true,
        entities: [{ entityKey: "issue:baseline", observedAt: capturedAt, state: null }],
      };
      const replacementBatch = batch([], 3, observationScope);
      yield* sink.commit(
        {
          ...replacementBatch,
          baselineSnapshot: replacement,
          coverageInterval: {
            ...replacementBatch.coverageInterval,
            historyGap: { reason: resetReason, gapFromAt: now, gapThroughAt: now, detectedAt: now },
          },
        },
        EntityVersion.make(2),
      );
      const query = yield* ObservationTruthQuery;
      const original = yield* query.readTruthSnapshot(observationScope);
      assert.deepStrictEqual(original.baseline, replacement);
      assert.deepStrictEqual(
        original.entities.map(({ entityKey }) => entityKey),
        ["issue:baseline"],
      );

      // Counting the carried gap as a reset stranded the replacement in the preceding generation.
      yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 3`;
      yield* sql`DELETE FROM exodus_observation_entities WHERE entity_key = 'issue:baseline'`;
      const delayed = {
        dedupeKey: "removed-snapshot",
        entityKey: "issue:removed",
        occurredAt: "2026-11-26T10:15:00.000Z",
        stateSnapshot: { open: true },
        summary: "Issue snapshot",
        payload: {},
      };
      const valid = {
        ...delayed,
        dedupeKey: "kept-snapshot",
        entityKey: "issue:kept",
        occurredAt: "2026-11-26T10:25:00.000Z",
      };
      const receipt = yield* sink.commit(
        { ...batch([], 4, observationScope), facts: [delayed, valid] },
        EntityVersion.make(3),
      );
      const before = yield* query.readTruthSnapshot(observationScope);
      assert.isNull(before.baseline);
      assert.deepStrictEqual(
        before.entities.map(({ entityKey }) => entityKey),
        ["issue:kept", "issue:removed"],
      );
      const [kept, removed] = before.entities;
      assert.deepStrictEqual(removed!.sourceRef, receipt.recordedFacts[0]!.sourceRef);
      assert.deepStrictEqual(kept!.sourceRef, receipt.recordedFacts[1]!.sourceRef);

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 16),
      );
      const repaired = yield* query.readTruthSnapshot(observationScope);
      assert.deepStrictEqual(repaired.baseline, replacement);
      assert.deepStrictEqual(repaired.entities, [...original.entities, kept!]);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(observationLedger)),
  );

  it.effect("preserves both events when repaired generations share a dedupe key", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* prepareObservationLedgerPredecessor();
      yield* seedObservationLedgerPredecessor();
      yield* seedObservationRotation();
      yield* runMigrations({ toMigrationInclusive: 16 });

      const sink = yield* ObservationFactSink;
      const dedupeKey = "repeated-fact";
      const firstBatch = batch([dedupeKey], 3, observationScope);
      const first = yield* sink.commit(
        {
          ...firstBatch,
          coverageInterval: {
            ...firstBatch.coverageInterval,
            historyGap: { reason: resetReason, gapFromAt: now, gapThroughAt: now, detectedAt: now },
          },
        },
        EntityVersion.make(2),
      );
      yield* sql`UPDATE exodus_observation_subscriptions SET collection_generation = 3`;
      const repeated = yield* sink.commit(
        batch([dedupeKey], 4, observationScope),
        EntityVersion.make(3),
      );
      assert.equal(repeated.recordedCount, 1);
      const firstFact = first.recordedFacts[0]!;
      const repeatedFact = repeated.recordedFacts[0]!;
      const [position] = yield* sql<{ sequence: number }>`
        SELECT sequence FROM exodus_observation_changes WHERE event_id = ${repeatedFact.eventId}
      `;
      const occupiedKey = `generation-repair:${position!.sequence}:0`;
      const occupied = yield* sink.commit(
        batch([occupiedKey], 5, observationScope),
        EntityVersion.make(4),
      );
      const occupiedFact = occupied.recordedFacts[0]!;
      const readEvents = sql`
        SELECT e.event_id AS eventId, e.dedupe_key AS dedupeKey, e.collection_generation AS generation
        FROM exodus_observation_events e
        JOIN exodus_observation_changes c USING (event_id, subscription_id)
        WHERE e.event_id IN (${firstFact.eventId}, ${repeatedFact.eventId}, ${occupiedFact.eventId})
        ORDER BY c.sequence
      `;
      assert.deepStrictEqual(yield* readEvents, [
        { eventId: firstFact.eventId, dedupeKey, generation: 2 },
        { eventId: repeatedFact.eventId, dedupeKey, generation: 3 },
        { eventId: occupiedFact.eventId, dedupeKey: occupiedKey, generation: 3 },
      ]);
      assert.deepStrictEqual((yield* readHistory).at(-1), [16, "ObservationLedgerHardening"]);

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > 16),
      );
      assert.deepStrictEqual(yield* readEvents, [
        { eventId: firstFact.eventId, dedupeKey, generation: 2 },
        {
          eventId: repeatedFact.eventId,
          dedupeKey: `generation-repair:${position!.sequence}:1`,
          generation: 2,
        },
        { eventId: occupiedFact.eventId, dedupeKey: occupiedKey, generation: 2 },
      ]);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);

      const retry = yield* sink.commit(
        batch([dedupeKey], 6, observationScope),
        EntityVersion.make(5),
      );
      assert.equal(retry.recordedCount, 0);
      assert.equal(retry.duplicateCount, 1);
      assert.deepStrictEqual(retry.recordedFacts, [{ ...firstFact, status: "duplicate" }]);
    }).pipe(Effect.provide(observationLedger)),
  );

  it.effect("assigns legacy baseline generations by change position when timestamps tie", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      yield* prepareObservationLedgerPredecessor();
      yield* seedObservationLedgerPredecessor();
      yield* seedObservationRotation();
      yield* seedLegacyBaseline("replacement");
      yield* sql`
        INSERT INTO exodus_observation_coverage_intervals (
          subscription_id, cursor_version, interval_ordinal, coverage_mode, gap_reason, created_at
        ) VALUES ('sub', 3, 0, 'history_gap', 'Collector retention was exceeded', ${now})
      `;
      yield* sql`
        CREATE TABLE exodus_observation_baselines (
          event_id TEXT PRIMARY KEY REFERENCES exodus_observation_events(event_id),
          subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id)
        ) STRICT
      `;
      yield* sql`
        INSERT INTO exodus_observation_baselines
        SELECT event_id, subscription_id FROM exodus_observation_events WHERE is_baseline = 1
      `;

      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`
        SELECT b.event_id, b.collection_generation AS baseline_generation,
          e.collection_generation AS event_generation, s.collection_generation AS current_generation
        FROM exodus_observation_baselines b
        JOIN exodus_observation_events e USING (event_id, subscription_id)
        JOIN exodus_observation_subscriptions s USING (subscription_id)
        ORDER BY b.event_id
      `,
        [
          {
            event_id: "baseline",
            baseline_generation: 1,
            event_generation: 1,
            current_generation: 2,
          },
          {
            event_id: "replacement",
            baseline_generation: 2,
            event_generation: 2,
            current_generation: 2,
          },
        ],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("enforces Bot skill and batch constraints", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);

      const now = "2026-11-25T00:00:00.000Z";
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot:orchid', 'Orchid', 'green', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', 'pi_global:/skills/review/SKILL.md', 0, 1, ${now})
      `;
      const badSkillFk = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:missing', 'skill-1', 1, 1, ${now})
      `);
      assert.isDefined(badSkillFk);
      const badSkillBlank = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', '   ', 1, 1, ${now})
      `);
      assert.isDefined(badSkillBlank);
      const badSkillEnabled = yield* Effect.flip(sql`
        INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
        VALUES ('bot:orchid', 'skill-2', 2, 1, ${now})
      `);
      assert.isDefined(badSkillEnabled);

      yield* sql`
        INSERT INTO exodus_bot_batches (
          batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id, source_ref,
          created_at, updated_at
        ) VALUES ('batch-1', 'user', NULL, NULL, NULL, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_bot_batch_items (
          batch_request_id, item_key, item_index, item_digest, item_payload_json,
          status, bot_id, error_code, error_message, created_at, updated_at
        ) VALUES (
          'batch-1', 'item-1', 0, 'digest-1', '{}',
          'succeeded', 'bot:orchid', NULL, NULL, ${now}, ${now}
        )
      `;
      const revertSucceeded = yield* Effect.flip(sql`
        UPDATE exodus_bot_batch_items
        SET status = 'failed', bot_id = NULL, error_code = 'internal_error', error_message = 'err'
        WHERE batch_request_id = 'batch-1' AND item_key = 'item-1'
      `);
      assert.isDefined(revertSucceeded);

      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* readHistory, migrationManifest);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rejects missing or conflicting baseline entries before writing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`UPDATE effect_sql_migrations SET name = 'OrchestrationEvents' WHERE migration_id = 1`;
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (3, 'ExodusBaseline')`;
      const before = yield* readHistory;
      const error = yield* Effect.flip(runMigrations());
      assert.include(error.message, "1_EngineBaselineV2 (recorded: OrchestrationEvents)");
      assert.include(error.message, "2_WorkflowsBaseline (recorded: nothing)");
      assert.deepStrictEqual(yield* readHistory, before);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("treats EngineBaseline as the recorded name of 1_EngineBaselineV2", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`UPDATE effect_sql_migrations SET name = 'EngineBaseline' WHERE migration_id = 1`;
      assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(1));
      assert.deepStrictEqual(yield* readHistory, [
        [1, "EngineBaseline"],
        ...migrationManifest.slice(1),
      ]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("migrates the desktop launch seed that recorded EngineBaseline", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-seed-" });
      const dbPath = path.join(dir, "statev2.sqlite");
      yield* fs.copyFile(
        path.join(
          import.meta.dirname,
          "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
        ),
        dbPath,
      );

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        const seededAt = "2026-11-26T00:00:00.000Z";
        for (const [effectId, status] of [
          ["eff-pending", "pending"],
          ["eff-succeeded", "succeeded"],
          ["eff-failed", "failed"],
          ["eff-cancelled", "cancelled"],
        ] as const) {
          yield* sql`
            INSERT INTO orchestration_v2_effect_outbox (
              effect_id, command_id, thread_id, effect_type, payload_json, status,
              available_at, created_at, updated_at
            ) VALUES (
              ${effectId}, 'cmd-seed', 'thread', 'provider-turn.start', '{}', ${status},
              ${seededAt}, ${seededAt}, ${seededAt}
            )
          `;
        }
        // Column only, no 001 table CHECK: plant the unpaired writes a weaker upgrade would keep.
        yield* sql`ALTER TABLE orchestration_v2_effect_outbox ADD COLUMN outcome_code TEXT`;
        yield* sql`
          UPDATE orchestration_v2_effect_outbox
          SET outcome_code = 'succeeded' WHERE effect_id = 'eff-pending'
        `;

        assert.isTrue(yield* hasPendingMigrations);
        assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(3));
        assert.deepStrictEqual(yield* readHistory, [
          [1, "EngineBaseline"],
          ...migrationManifest.slice(1),
        ]);
        assert.deepStrictEqual(
          yield* sql<{ name: string }>`
            SELECT name FROM sqlite_master WHERE name = 'orchestration_v2_command_receipts'
          `,
          [{ name: "orchestration_v2_command_receipts" }],
        );
        assert.deepStrictEqual(
          yield* sql<{ name: string }>`
            SELECT name FROM sqlite_master WHERE name = 'exodus_observation_subscriptions'
          `,
          [{ name: "exodus_observation_subscriptions" }],
        );
        assert.deepStrictEqual(
          yield* sql<{ name: string }>`
            SELECT name FROM sqlite_master WHERE name = 'exodus_rooms'
          `,
          [{ name: "exodus_rooms" }],
        );
        const outboxColumns = yield* sql<{ name: string }>`
          PRAGMA table_info(orchestration_v2_effect_outbox)
        `;
        assert.isTrue(outboxColumns.some(({ name }) => name === "outcome_code"));
        const receiptColumns = yield* sql<{ name: string }>`
          PRAGMA table_info(orchestration_command_receipts)
        `;
        assert.isTrue(receiptColumns.some(({ name }) => name === "result_proof_json"));
        assert.deepStrictEqual(
          yield* sql<{ effect_id: string; status: string; outcome_code: string | null }>`
            SELECT effect_id, status, outcome_code FROM orchestration_v2_effect_outbox
            ORDER BY effect_id
          `,
          [
            { effect_id: "eff-cancelled", status: "cancelled", outcome_code: "cancelled" },
            { effect_id: "eff-failed", status: "failed", outcome_code: "failed" },
            { effect_id: "eff-pending", status: "pending", outcome_code: null },
            { effect_id: "eff-succeeded", status: "succeeded", outcome_code: "succeeded" },
          ],
        );
        const [table] = yield* sql<{ sql: string }>`
          SELECT sql FROM sqlite_master
          WHERE type = 'table' AND name = 'orchestration_v2_effect_outbox'
        `;
        assert.isDefined(table);
        assert.include(table?.sql ?? "", "status = 'succeeded' AND outcome_code = 'succeeded'");
        yield* Effect.flip(sql`
          UPDATE orchestration_v2_effect_outbox
          SET status = 'succeeded' WHERE effect_id = 'eff-pending'
        `);
        yield* Effect.flip(sql`
          UPDATE orchestration_v2_effect_outbox
          SET outcome_code = 'succeeded' WHERE effect_id = 'eff-pending'
        `);
        yield* sql`SELECT outcome_code FROM orchestration_v2_effect_outbox`;
        yield* sql`SELECT result_proof_json FROM orchestration_command_receipts`;
        assert.deepStrictEqual(yield* runMigrations(), []);
        assert.isFalse(yield* hasPendingMigrations);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "completes bot expansion after an interrupted first table instead of treating it as the whole group",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-partial-" });
        const dbPath = path.join(dir, "statev2.sqlite");
        yield* fs.copyFile(
          path.join(
            import.meta.dirname,
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
          ),
          dbPath,
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA foreign_keys = ON`;
          yield* sql`
            CREATE TABLE exodus_bot_skill_configs (
              bot_id TEXT NOT NULL,
              skill_id TEXT NOT NULL,
              enabled INTEGER NOT NULL,
              version INTEGER NOT NULL,
              updated_at TEXT NOT NULL,
              PRIMARY KEY (bot_id, skill_id)
            )
          `;
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name IN (
                'exodus_bot_skill_configs',
                'exodus_bot_batches',
                'exodus_bot_batch_items',
                'exodus_bot_deletion_jobs',
                'exodus_bot_deletion_steps'
              )
              ORDER BY name
            `,
            [{ name: "exodus_bot_skill_configs" }],
          );

          assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(3));
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name IN (
                'exodus_bot_skill_configs',
                'exodus_bot_batches',
                'exodus_bot_batch_items',
                'exodus_bot_deletion_jobs',
                'exodus_bot_deletion_steps',
                'exodus_rooms'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_bot_batch_items" },
              { name: "exodus_bot_batches" },
              { name: "exodus_bot_deletion_jobs" },
              { name: "exodus_bot_deletion_steps" },
              { name: "exodus_bot_skill_configs" },
              { name: "exodus_rooms" },
            ],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps rows in a leftover skill-config table while filling the rest of the bot expansion",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-skill-row-" });
        const dbPath = path.join(dir, "statev2.sqlite");
        yield* fs.copyFile(
          path.join(
            import.meta.dirname,
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
          ),
          dbPath,
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA foreign_keys = ON`;
          yield* sql`
            CREATE TABLE exodus_bot_skill_configs (
              bot_id TEXT NOT NULL,
              skill_id TEXT NOT NULL,
              enabled INTEGER NOT NULL,
              version INTEGER NOT NULL,
              updated_at TEXT NOT NULL,
              PRIMARY KEY (bot_id, skill_id)
            )
          `;
          yield* sql`
            INSERT INTO exodus_bot_skill_configs (bot_id, skill_id, enabled, version, updated_at)
            VALUES ('bot-keep', 'skill-keep', 1, 1, '2026-01-01T00:00:00.000Z')
          `;

          assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(3));
          assert.deepStrictEqual(
            yield* sql<{ bot_id: string; skill_id: string; enabled: number }>`
              SELECT bot_id, skill_id, enabled FROM exodus_bot_skill_configs
            `,
            [{ bot_id: "bot-keep", skill_id: "skill-keep", enabled: 1 }],
          );
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name IN (
                'exodus_bot_batches',
                'exodus_bot_batch_items',
                'exodus_bot_deletion_jobs',
                'exodus_bot_deletion_steps'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_bot_batch_items" },
              { name: "exodus_bot_batches" },
              { name: "exodus_bot_deletion_jobs" },
              { name: "exodus_bot_deletion_steps" },
            ],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps compaction rows and unique indexes while filling a missing conversation expansion table",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-compaction-" });
        const dbPath = path.join(dir, "statev2.sqlite");
        yield* fs.copyFile(
          path.join(
            import.meta.dirname,
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
          ),
          dbPath,
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA foreign_keys = ON`;
          yield* sql`
            CREATE TABLE exodus_compaction_records (
              compaction_id TEXT PRIMARY KEY,
              conversation_id TEXT NOT NULL,
              binding_id TEXT NOT NULL,
              thread_id TEXT NOT NULL,
              provider_thread_id TEXT NOT NULL,
              pi_entry_id TEXT NOT NULL,
              summary_text TEXT NOT NULL,
              covered_run_ordinal_from INTEGER NOT NULL,
              covered_run_ordinal_to INTEGER NOT NULL,
              constituent_sources_json TEXT NOT NULL,
              created_at TEXT NOT NULL
            )
          `;
          yield* sql`
            CREATE UNIQUE INDEX exodus_compaction_records_binding_entry_idx
            ON exodus_compaction_records (binding_id, pi_entry_id)
          `;
          yield* sql`
            INSERT INTO exodus_compaction_records (
              compaction_id, conversation_id, binding_id, thread_id, provider_thread_id,
              pi_entry_id, summary_text, covered_run_ordinal_from, covered_run_ordinal_to,
              constituent_sources_json, created_at
            ) VALUES (
              'comp-keep', 'conv-keep', 'bind-keep', 'thread-keep', 'pi-thread',
              'entry-keep', 'Keep this summary', 1, 2, '[]', '2026-01-01T00:00:00.000Z'
            )
          `;

          assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(3));
          assert.deepStrictEqual(
            yield* sql<{ compaction_id: string; pi_entry_id: string }>`
              SELECT compaction_id, pi_entry_id FROM exodus_compaction_records
            `,
            [{ compaction_id: "comp-keep", pi_entry_id: "entry-keep" }],
          );
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'index' AND name = 'exodus_compaction_records_binding_entry_idx'
            `,
            [{ name: "exodus_compaction_records_binding_entry_idx" }],
          );
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name IN (
                'exodus_chapter_anchors',
                'exodus_compaction_records',
                'exodus_handoff_evidence'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_chapter_anchors" },
              { name: "exodus_compaction_records" },
              { name: "exodus_handoff_evidence" },
            ],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "keeps work-item rows and unique indexes while filling missing work expansion tables",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-work-row-" });
        const dbPath = path.join(dir, "statev2.sqlite");
        yield* fs.copyFile(
          path.join(
            import.meta.dirname,
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
          ),
          dbPath,
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA foreign_keys = ON`;
          const timestamp = "2026-01-01T00:00:00.000Z";
          yield* sql`
            INSERT INTO exodus_bots (
              bot_id, name, identity_color, lifecycle, is_main, version, created_at, updated_at
            ) VALUES ('bot-keep', 'Keep', 'sage', 'active', 1, 1, ${timestamp}, ${timestamp})
          `;
          yield* sql`
            INSERT INTO exodus_conversations (
              conversation_id, kind, bot_id, room_id, version, created_at, updated_at
            ) VALUES ('conv-keep', 'main', 'bot-keep', NULL, 1, ${timestamp}, ${timestamp})
          `;
          yield* sql`
            INSERT INTO exodus_execution_bindings (
              binding_id, conversation_id, bot_id, kind, generation, cwd, thread_id,
              status, version, created_at, updated_at
            ) VALUES (
              'bind-keep', 'conv-keep', 'bot-keep', 'bot_main', 1, '/scratch', 'thread-keep',
              'valid', 1, ${timestamp}, ${timestamp}
            )
          `;
          yield* sql`
            CREATE TABLE exodus_work_items (
              work_item_id TEXT PRIMARY KEY,
              title TEXT,
              goal TEXT NOT NULL,
              completion_condition TEXT NOT NULL,
              origin_conversation_id TEXT,
              origin_binding_id TEXT,
              origin_message_id TEXT,
              origin_initiator_kind TEXT NOT NULL,
              origin_initiator_bot_id TEXT,
              origin_delivery_id TEXT,
              workflow_run_id TEXT,
              workflow_step_name TEXT,
              origin_audience_json TEXT NOT NULL,
              responsible_bot_id TEXT NOT NULL,
              project_id TEXT,
              status TEXT NOT NULL,
              waiting_reason TEXT,
              current_attempt_id TEXT,
              result_source_id TEXT,
              result_source_revision INTEGER,
              artifacts_json TEXT NOT NULL DEFAULT '[]',
              version INTEGER NOT NULL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              UNIQUE (work_item_id, origin_conversation_id, origin_binding_id)
            )
          `;
          yield* sql`
            CREATE UNIQUE INDEX exodus_work_items_delivery_idx
            ON exodus_work_items (origin_delivery_id) WHERE origin_delivery_id IS NOT NULL
          `;
          yield* sql`
            CREATE UNIQUE INDEX exodus_work_items_workflow_step_idx
            ON exodus_work_items (workflow_run_id, workflow_step_name)
            WHERE workflow_run_id IS NOT NULL AND workflow_step_name IS NOT NULL
          `;
          yield* sql`
            INSERT INTO exodus_work_items (
              work_item_id, title, goal, completion_condition,
              origin_conversation_id, origin_binding_id, origin_message_id,
              origin_initiator_kind, origin_initiator_bot_id, origin_audience_json,
              responsible_bot_id, status, artifacts_json, version, created_at, updated_at
            ) VALUES (
              'work-keep', 'Keep this work', 'Keep this work', 'Done',
              'conv-keep', 'bind-keep', 'msg-keep',
              'bot', 'bot-keep', '{"kind":"bot_private","botId":"bot-keep"}',
              'bot-keep', 'open', '[]', 1, ${timestamp}, ${timestamp}
            )
          `;

          assert.deepStrictEqual(
            yield* runMigrations({ personaSeedStateDir: dir }),
            migrationManifest.slice(3),
          );
          assert.deepStrictEqual(
            yield* sql<{ work_item_id: string; goal: string }>`
              SELECT work_item_id, goal FROM exodus_work_items
            `,
            [{ work_item_id: "work-keep", goal: "Keep this work" }],
          );
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'index' AND name IN (
                'exodus_work_items_delivery_idx',
                'exodus_work_items_workflow_step_idx'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_work_items_delivery_idx" },
              { name: "exodus_work_items_workflow_step_idx" },
            ],
          );
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE type = 'table' AND name IN (
                'exodus_work_items',
                'exodus_work_attempts',
                'exodus_work_deliveries'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_work_attempts" },
              { name: "exodus_work_deliveries" },
              { name: "exodus_work_items" },
            ],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "rolls back expanded 003 objects when the foreign key check fails and completes them on retry",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "desktop-launch-fk-" });
        const dbPath = path.join(dir, "statev2.sqlite");
        yield* fs.copyFile(
          path.join(
            import.meta.dirname,
            "../../../../../../scripts/fixtures/desktop-launch/statev2.sqlite",
          ),
          dbPath,
        );

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`PRAGMA foreign_keys = OFF`;
          yield* sql`
            INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
            VALUES ('missing-task', 'replay-key', 'delivery', 1000)
          `;
          yield* sql`PRAGMA foreign_keys = ON`;

          const error = yield* Effect.flip(runMigrations());
          if (error._tag !== "MigrationError") return yield* Effect.die(error);
          assert.equal(error.kind, "BadState");
          assert.include(error.message, "foreign key violation");
          assert.deepStrictEqual(yield* readHistory, [
            [1, "EngineBaseline"],
            [2, "WorkflowsBaseline"],
            [3, "ExodusBaseline"],
          ]);
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master WHERE name IN (
                'exodus_bot_skill_configs', 'exodus_rooms', 'exodus_observation_subscriptions'
              )
            `,
            [],
          );

          yield* sql`DELETE FROM scheduled_task_webhook_replay_keys WHERE task_id = 'missing-task'`;
          assert.deepStrictEqual(yield* runMigrations(), migrationManifest.slice(3));
          assert.deepStrictEqual(
            yield* sql<{ name: string }>`
              SELECT name FROM sqlite_master
              WHERE name IN (
                'exodus_bot_skill_configs', 'exodus_bot_batches', 'exodus_rooms'
              )
              ORDER BY name
            `,
            [
              { name: "exodus_bot_batches" },
              { name: "exodus_bot_skill_configs" },
              { name: "exodus_rooms" },
            ],
          );
          assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects retired migration IDs and names in a complete baseline ledger", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      for (const [id, name] of [
        [4, "UnexpectedMigrationName"],
        [14, "EngineReceiptProofAndOutboxOutcome"],
        [42, "ExodusAutomationGrantsAndDisclosure"],
      ] as const) {
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})`;
        yield* sql`PRAGMA query_only = ON`;
        const error = yield* Effect.flip(runMigrations());
        assert.include(error.message, "incompatible migration history");
        assert.include(error.message, `${id}_${name}`);
        const expected = [...migrationManifest, [id, name] as const].toSorted(
          ([left], [right]) => left - right,
        );
        assert.deepStrictEqual(yield* readHistory, expected);
        yield* sql`PRAGMA query_only = OFF`;
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${id}`;
      }
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("rolls back a baseline and its ledger entry when the foreign key check fails", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 1 });
      yield* sql`PRAGMA foreign_keys = OFF`;
      yield* sql`
        INSERT INTO scheduled_task_webhook_replay_keys (task_id, replay_key, delivery_id, expires_at)
        VALUES ('missing-task', 'replay-key', 'delivery', 1000)
      `;
      yield* sql`PRAGMA foreign_keys = ON`;

      const error = yield* Effect.flip(runMigrations());
      if (error._tag !== "MigrationError") return yield* Effect.die(error);
      assert.equal(error.kind, "Failed");
      assert.deepInclude(error.cause, {
        message: "Database migration detected 1 foreign key violation(s).",
      });
      assert.deepStrictEqual(yield* readHistory, [[1, "EngineBaselineV2"]]);
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'workflow_runs'`,
        [],
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_keys`, [{ foreign_keys: 1 }]);
    }).pipe(Effect.provide(sqlite)),
  );
});

it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "../../../../src/composition/startup/migrations");
    const files = (yield* fs.readDirectory(dir, { recursive: true })).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(path.basename(name));
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
    const headFile = `${String(BUILD_MIGRATION_HEAD).padStart(3, "0")}_${migrationManifest.at(-1)![1]}.ts`;
    // The launcher must discover the migration head without relying on the top-level directory.
    assert.notInclude(yield* fs.readDirectory(dir), headFile);
  }).pipe(Effect.provide(NodeServices.layer)),
);

const now = "2026-11-26T00:00:00.000Z";

const validResultProofJson = JSON.stringify({
  schemaVersion: 1,
  commandType: "queue.resume",
  target: { kind: "thread", threadId: "th-1" },
  outcome: { kind: "resumed", resumedRunIds: ["run-1"] },
  queueVersion: 2,
  pauseVersion: 3,
  affectedRunIds: ["run-1"],
});

it.effect("validates receipt proofs and requires compatible terminal outbox outcomes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });

    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, command_type
      ) VALUES ('cmd-no-proof', 'thread', 'thread', ${now}, 1, 'accepted', 'queue.resume')
    `;
    assert.deepEqual(yield* sql`SELECT result_proof_json FROM orchestration_command_receipts`, [
      { result_proof_json: null },
    ]);

    for (const [status, outcomeCode] of [
      ["pending", null],
      ["running", null],
      ["succeeded", "succeeded"],
      ["failed", "failed"],
      ["failed", "denied"],
      ["failed", "unreadable"],
      ["cancelled", "cancelled"],
      ["cancelled", "denied"],
      ["cancelled", "unknown_native_effect"],
    ] as const) {
      yield* sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          available_at, created_at, updated_at
        ) VALUES (
          ${JSON.stringify([status, outcomeCode])}, 'cmd-no-proof', 'thread', 'provider-turn.start',
          '{}', ${status}, ${outcomeCode}, ${now}, ${now}, ${now}
        )
      `;
    }

    yield* Effect.flip(sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-bad-proof', 'thread', 'th-1', ${now}, 2, 'accepted', NULL, 'queue.resume', '{}')
    `);
    yield* sql`
      INSERT INTO orchestration_command_receipts (
        command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence,
        status, error, command_type, result_proof_json
      ) VALUES ('cmd-good-proof', 'thread', 'th-1', ${now}, 3, 'accepted', NULL, 'queue.resume', ${validResultProofJson})
    `;

    for (const [status, outcomeCode] of [
      ["pending", "failed"],
      ["running", "succeeded"],
      ["succeeded", null],
      ["succeeded", "failed"],
      ["failed", null],
      ["failed", "unknown_native_effect"],
      ["cancelled", null],
      ["cancelled", "unreadable"],
    ] as const) {
      yield* Effect.flip(sql`
        INSERT INTO orchestration_v2_effect_outbox (
          effect_id, command_id, thread_id, effect_type, payload_json, status, outcome_code,
          attempt_count, available_at, created_at, updated_at
        ) VALUES (
          'eff-invalid', 'cmd-no-proof', 'th-1', 'provider-turn.start', '{}', ${status}, ${outcomeCode},
          0, ${now}, ${now}, ${now}
        )
      `);
    }

    const indexes = yield* sql<{ name: string }>`
      SELECT name FROM sqlite_master
      WHERE type = 'index'
        AND tbl_name IN ('orchestration_command_receipts', 'orchestration_v2_effect_outbox')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `;
    assert.deepEqual(
      indexes.map((row) => row.name),
      [
        "idx_orch_command_receipts_aggregate",
        "idx_orch_command_receipts_sequence",
        "orchestration_v2_effect_outbox_claim_idx",
        "orchestration_v2_effect_outbox_command_idx",
        "orchestration_v2_effect_outbox_thread_status_idx",
      ],
    );
    assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
  }).pipe(Effect.provide(sqlite)),
);

it.effect("uses the retained indexes for scheduled task reads", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 1 });
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
        model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
        created_at, updated_at, next_run_at, last_run_status, run_count
      ) VALUES ('task', 'Task', 'Review', 1, '{}', 'project', '{}', '{}', 'full-access', 'default',
                'user', 'web', ${now}, ${now}, ${now}, 'never', 0)
    `;
    assert.deepEqual(yield* sql`SELECT task_id, next_run_at FROM scheduled_tasks`, [
      { task_id: "task", next_run_at: now },
    ]);
    assert.deepEqual(
      yield* sql`SELECT name FROM pragma_index_info('idx_scheduled_tasks_due') ORDER BY seqno`,
      [{ name: "next_run_at" }, { name: "task_id" }],
    );
    const duePlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id FROM scheduled_tasks
      WHERE enabled = 1 AND next_run_at IS NOT NULL AND last_run_status <> 'running'
        AND next_run_at <= ${now} AND (next_run_at, task_id) > (${now}, 'a')
      ORDER BY next_run_at, task_id LIMIT 10
    `;
    const listPlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id, created_at FROM scheduled_tasks WHERE created_at = ${now} AND task_id > 'a'
      UNION ALL SELECT task_id, created_at FROM scheduled_tasks WHERE created_at < ${now}
      ORDER BY created_at DESC, task_id ASC LIMIT 10
    `;
    const projectPlan = yield* sql<{ detail: string }>`
      EXPLAIN QUERY PLAN SELECT task_id FROM scheduled_tasks WHERE project_id = 'project'
      ORDER BY updated_at DESC, task_id DESC LIMIT 10
    `;
    for (const [plan, index] of [
      [duePlan, "idx_scheduled_tasks_due"],
      [listPlan, "idx_scheduled_tasks_list"],
      [projectPlan, "idx_scheduled_tasks_project_updated"],
    ] as const) {
      assert.isTrue(
        plan.some(({ detail }) => detail.includes(index)),
        JSON.stringify(plan),
      );
      assert.isFalse(
        plan.some(({ detail }) => detail.includes("TEMP B-TREE")),
        JSON.stringify(plan),
      );
    }
  }).pipe(Effect.provide(sqlite)),
);

describe("migration 018 conversation read cursors", () => {
  it.effect("registers migration 018 and enforces read cursor integrity and monotonicity", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(migrationManifest.find(([id]) => id === 18)?.slice(0, 2), [
        18,
        "ConversationReadCursors",
      ]);

      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`PRAGMA foreign_keys = ON`;

      yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
          ) VALUES ('bot-1', 'Bot One', 'green', 'active', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES
            ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now}),
            ('conv-room', 'room', NULL, 'room-1', 1, ${now}, ${now}),
            ('conv-fork', 'fork', 'bot-1', NULL, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
            thread_id, status, version, created_at, updated_at
          ) VALUES (
            'bind-1', 'conv-main', 'bot-1', 'bot_main', 1, NULL, '/workspace',
            'th-main-1', 'valid', 1, ${now}, ${now}
          )
        `;
      yield* sql`
          INSERT INTO exodus_rooms (
            room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
          ) VALUES ('room-1', 'conv-room', 'Room One', 'bot-1', NULL, 3, 1, ${now}, ${now})
        `;
      yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-rmsg-2', 'room', 'room-1', 'room_message', 'room-1', 'rmsg-2',
            'bot', 'bot-1', 1, 'digest-2', 'committed', ${now}, NULL
          )
        `;
      yield* sql`
          INSERT INTO exodus_room_messages (
            message_id, room_id, seq, author_kind, author_bot_id, source_id, revision,
            publication_status, mentions_json, body_text, created_at, updated_at
          ) VALUES (
            'rmsg-2', 'room-1', 2, 'bot', 'bot-1', 'src-rmsg-2', 1,
            'committed', '[]', 'Hello room', ${now}, ${now}
          )
        `;

      // Valid Main row with timeline anchor and read-ahead JSON
      yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-main', 'main', 'bind-1', 'item-1',
            'msg-1', 1000, '[{"bindingId":"bind-1","turnItemId":"item-2","messageId":"msg-2"}]',
            NULL, NULL, NULL, '[]',
            'web-1', 1, ${now}, ${now}
          )
        `;

      // Valid Room row starting at watermark 0 (pre-commit watermark + read-ahead)
      yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-room', 'room', NULL, NULL,
            NULL, NULL, '[]',
            'room-1', 0, NULL, '[2]',
            'desktop-1', 1, ${now}, ${now}
          )
        `;

      // Reject cross-kind field mixing (CHECK constraint)
      const mixedInsertError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'fork', 'bind-1', 'item-3',
            NULL, 2000, '[]',
            'room-1', 1, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(mixedInsertError);

      // Reject unknown conversation target (FOREIGN KEY / trigger)
      const missingTargetError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-missing', 'main', NULL, NULL,
            NULL, NULL, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(missingTargetError);

      // Reject binding belonging to another conversation (BEFORE INSERT trigger)
      const foreignBindingError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'fork', 'bind-1', 'item-1',
            NULL, 1000, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(foreignBindingError);

      // Reject mismatched conversation kind (FOREIGN KEY on (conversation_id, conversation_kind))
      const wrongKindError = yield* sql`
          INSERT INTO exodus_conversation_read_cursors (
            conversation_id, conversation_kind, anchor_binding_id, anchor_turn_item_id,
            anchor_message_id, anchor_effective_time_ms, read_ahead_anchors_json,
            room_id, room_committed_seq, room_message_id, room_read_ahead_seqs_json,
            last_device_source, cursor_version, marked_at, updated_at
          ) VALUES (
            'conv-fork', 'main', NULL, NULL,
            NULL, NULL, '[]',
            NULL, NULL, NULL, '[]',
            NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
      assert.isDefined(wrongKindError);

      // Reject immutable column update and version / room_committed_seq regression (BEFORE UPDATE trigger)
      const immutableKindError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET conversation_kind = 'fork', cursor_version = 2
          WHERE conversation_id = 'conv-main'
        `.pipe(Effect.flip);
      assert.isDefined(immutableKindError);

      const sameVersionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET cursor_version = 1
          WHERE conversation_id = 'conv-main'
        `.pipe(Effect.flip);
      assert.isDefined(sameVersionError);

      yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET room_committed_seq = 2, room_message_id = 'rmsg-2', room_read_ahead_seqs_json = '[]',
              cursor_version = 2, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `;

      const versionRegressionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET cursor_version = 1, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `.pipe(Effect.flip);
      assert.isDefined(versionRegressionError);

      const roomSeqRegressionError = yield* sql`
          UPDATE exodus_conversation_read_cursors
          SET room_committed_seq = 1, cursor_version = 3, updated_at = ${now}
          WHERE conversation_id = 'conv-room'
        `.pipe(Effect.flip);
      assert.isDefined(roomSeqRegressionError);
      assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
    }).pipe(Effect.provide(sqlite)),
  );
});

describe("migration 019 worker dispatch and automation reports", () => {
  it.effect(
    "upgrades pre-019 work items and enforces work, grant-request, and report constraints",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(BUILD_MIGRATION_HEAD, 37);
        assert.deepStrictEqual(migrationManifest.find(([id]) => id === 19)?.slice(0, 2), [
          19,
          "WorkerDispatchAndReports",
        ]);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 18 });

        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
          ) VALUES ('bot-1', 'Bot One', 'green', 'active', NULL, 1, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO exodus_conversations (
            conversation_id, kind, bot_id, room_id, version, created_at, updated_at
          ) VALUES ('conv-main', 'main', 'bot-1', NULL, 1, ${now}, ${now})
        `;
        yield* sql`
          INSERT INTO exodus_execution_bindings (
            binding_id, conversation_id, bot_id, kind, generation, project_id, cwd,
            thread_id, status, version, created_at, updated_at
          ) VALUES (
            'bind-main', 'conv-main', 'bot-1', 'bot_main', 1, NULL, '/workspace',
            'th-main-1', 'valid', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-bot-priv', 'bot_private', 'bot-1', 'thread_message', 'th-main-1', 'msg-1',
            'bot', 'bot-1', 1, 'digest-1', 'committed', ${now}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_initiator_kind, origin_audience_json, responsible_bot_id,
            status, waiting_reason, version, created_at, updated_at
          ) VALUES (
            'work-legacy-user', 'Legacy task', 'Done', 'conv-main', 'bind-main',
            'user', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'waiting', 'user_decision', 1, ${now}, ${now}
          ), (
            'work-legacy-completed', 'Completed task', 'Done', 'conv-main', 'bind-main',
            'user', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'completed', NULL, 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO exodus_work_attempts (
            attempt_id, work_item_id, attempt_ordinal, binding_id, child_thread_id,
            launch_mode, phase, terminal_outcome, version, created_at, updated_at
          ) VALUES (
            'attempt-legacy-user', 'work-legacy-user', 1, 'bind-main', 'child-legacy-user',
            'idle_standalone', 'accepted', NULL, 1, ${now}, ${now}
          ), (
            'attempt-legacy-completed', 'work-legacy-completed', 1, 'bind-main', 'child-legacy-completed',
            'idle_standalone', 'result_committed', 'completed', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          UPDATE exodus_work_items SET current_attempt_id =
            CASE work_item_id WHEN 'work-legacy-user' THEN 'attempt-legacy-user'
              ELSE 'attempt-legacy-completed' END
        `;

        assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 19 }), [
          [19, "WorkerDispatchAndReports"],
        ]);
        assert.deepEqual(
          yield* sql`
            SELECT origin_initiator_kind, origin_initiator_bot_id, causal_root_id, causal_depth,
              status, waiting_reason, version
            FROM exodus_work_items ORDER BY work_item_id
          `,
          [
            {
              origin_initiator_kind: "bot",
              origin_initiator_bot_id: "bot-1",
              causal_root_id: null,
              causal_depth: 0,
              status: "completed",
              waiting_reason: null,
              version: 1,
            },
            {
              origin_initiator_kind: "bot",
              origin_initiator_bot_id: "bot-1",
              causal_root_id: null,
              causal_depth: 0,
              status: "cancelled",
              waiting_reason: null,
              version: 2,
            },
          ],
        );
        assert.deepEqual(
          yield* sql`
            SELECT phase, terminal_outcome, failure_reason, version
            FROM exodus_work_attempts ORDER BY attempt_id
          `,
          [
            {
              phase: "result_committed",
              terminal_outcome: "completed",
              failure_reason: null,
              version: 1,
            },
            {
              phase: "result_committed",
              terminal_outcome: "cancelled",
              failure_reason: "Retired user-initiated Worker cancelled during migration",
              version: 2,
            },
          ],
        );
        assert.deepEqual(
          yield* sql`SELECT owner_bot_id FROM exodus_source_refs WHERE source_id = 'src-bot-priv'`,
          [{ owner_bot_id: "bot-1" }],
        );

        // User-initiated work items are rejected after migration 019.
        const userOriginError = yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_initiator_kind, origin_audience_json, responsible_bot_id,
            status, version, created_at, updated_at
          ) VALUES (
            'work-user-rejected', 'Disallowed', 'Done', 'conv-main', 'bind-main',
            'user', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'open', 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
        assert.isDefined(userOriginError);

        // Rejected status, causal lineage, and project_grant_approval waiting reason are valid.
        yield* sql`
          INSERT INTO exodus_work_items (
            work_item_id, goal, completion_condition, origin_conversation_id, origin_binding_id,
            origin_initiator_kind, origin_initiator_bot_id, origin_audience_json, responsible_bot_id,
            project_id, status, waiting_reason, causal_root_id, causal_depth, version, created_at, updated_at
          ) VALUES (
            'work-grant-wait', 'Grant check', 'Done', 'conv-main', 'bind-main',
            'bot', 'bot-1', '{"kind":"bot_private","botId":"bot-1"}', 'bot-1',
            'proj-1', 'waiting', 'project_grant_approval', 'root-1', 1, 1, ${now}, ${now}
          )
        `;
        yield* sql`
          UPDATE exodus_work_items
          SET status = 'rejected', waiting_reason = NULL, rejection_reason = 'Grant denied',
              version = 2, updated_at = ${now}
          WHERE work_item_id = 'work-grant-wait'
        `;

        const resurrectRejectedError = yield* sql`
          UPDATE exodus_work_items
          SET status = 'running', rejection_reason = NULL, version = 3, updated_at = ${now}
          WHERE work_item_id = 'work-grant-wait'
        `.pipe(Effect.flip);
        assert.isDefined(resurrectRejectedError);

        // Project grant request constraints & triggers
        yield* sql`
          INSERT INTO exodus_project_grant_requests (
            request_id, target_kind, bot_id, project_id, conversation_id, work_item_id,
            status, pending_payload_json, reason, decided_at, version, created_at, updated_at
          ) VALUES (
            'grant-req-1', 'worker_dispatch', 'bot-1', 'proj-1', 'conv-main', 'work-grant-wait',
            'pending', '{"goal":"Grant check"}', NULL, NULL, 1, ${now}, ${now}
          )
        `;
        const duplicatePendingError = yield* sql`
          INSERT INTO exodus_project_grant_requests (
            request_id, target_kind, bot_id, project_id, conversation_id, work_item_id,
            status, pending_payload_json, reason, decided_at, version, created_at, updated_at
          ) VALUES (
            'grant-req-2', 'worker_dispatch', 'bot-1', 'proj-1', 'conv-main', 'work-grant-wait',
            'pending', NULL, NULL, NULL, 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
        assert.isDefined(duplicatePendingError);

        yield* sql`
          UPDATE exodus_project_grant_requests
          SET status = 'rejected', reason = 'Denied', decided_at = ${now}, version = 2, updated_at = ${now}
          WHERE request_id = 'grant-req-1'
        `;
        const mutateTerminalGrantError = yield* sql`
          UPDATE exodus_project_grant_requests
          SET status = 'approved', version = 3, updated_at = ${now}
          WHERE request_id = 'grant-req-1'
        `.pipe(Effect.flip);
        assert.isDefined(mutateTerminalGrantError);

        // Observation rule report target + automation_report source + report constraints
        yield* sql`
          INSERT INTO exodus_observation_subscriptions (
            subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
            owner_kind, owner_id, status, version, created_at, updated_at
          ) VALUES ('sub-report', 'webhook', 'target', 'creds', 'all', 'user_private', 'user', 'active', 1, ${now}, ${now})
        `;
        const botWorkerRuleAction = JSON.stringify({
          schemaVersion: 1,
          executorKind: "bot_worker",
          toolIds: [],
          audience: { kind: "user_private" },
          subject: "Inspect observation",
          params: {},
        });
        yield* sql`
          INSERT INTO exodus_observation_rules (
            rule_id, subscription_id, executor_kind, responsible_bot_id, report_target_conversation_id,
            creator_kind, action_json, coalesce_window_ms, offline_catchup_enabled,
            max_wakes_per_window, quota_window_ms, status, version, created_at, updated_at
          ) VALUES (
            'rule-report', 'sub-report', 'bot_worker', 'bot-1', 'conv-main',
            'user', ${botWorkerRuleAction}, 0, 0, 1, 60000, 'active', 1, ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO exodus_observation_deliveries (
            delivery_id, subscription_id, rule_id, rule_version, channel, coalesce_key,
            event_ids_json, source_refs_json, status, created_at, updated_at
          ) VALUES (
            'del-report-1', 'sub-report', 'rule-report', 1, 'worker_execution', 'ck-1',
            '[]', '[]', 'admitted', ${now}, ${now}
          )
        `;
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            'src-report-1', 'bot_private', 'bot-1', 'automation_report', 'rule-report', 'report-1',
            'system', NULL, 1, 'digest-report-1', 'committed', ${now}, NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_automation_reports (
            report_id, rule_id, delivery_id, work_item_id, target_conversation_id, responsible_bot_id,
            author_label, source_id, source_revision, delivery_status, title, summary,
            body_markdown, evidence_refs_json, withheld_reason, version, created_at, updated_at
          ) VALUES (
            'report-1', 'rule-report', 'del-report-1', 'work-grant-wait', 'conv-main', 'bot-1',
            'Watcher', 'src-report-1', 1, 'delivered', 'Check Complete', 'Clean run',
            '# Clean run', '[]', NULL, 1, ${now}, ${now}
          )
        `;
        const duplicateReportError = yield* sql`
          INSERT INTO exodus_automation_reports (
            report_id, rule_id, delivery_id, work_item_id, target_conversation_id, responsible_bot_id,
            author_label, source_id, source_revision, delivery_status, title, summary,
            body_markdown, evidence_refs_json, withheld_reason, version, created_at, updated_at
          ) VALUES (
            'report-2', 'rule-report', 'del-report-1', 'work-grant-wait', 'conv-main', 'bot-1',
            'Watcher', 'src-report-1', 1, 'withheld_disclosure', 'Dup', 'Dup',
            '# Dup', '[]', 'Denied', 1, ${now}, ${now}
          )
        `.pipe(Effect.flip);
        assert.isDefined(duplicateReportError);
        assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
      }).pipe(Effect.provide(sqlite)),
  );
});

describe("migration 020 persona self-habits cognitive seed", () => {
  const personaSqlite = Layer.mergeAll(
    sqlite,
    ServerConfig.layerTest(process.cwd(), { prefix: "persona-self-habits-seed-" }),
  ).pipe(Layer.provideMerge(NodeServices.layer));

  it.effect(
    "reclassifies legacy self_agreement seeds and moves seed trigger constraint exclusively to self_habits",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(
          migrationManifest.find(([id]) => id === 21),
          [21, "PersonaSelfHabitsBackfill"],
        );

        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 19 });
        // 003 now matches 020 (seed belongs on self_habits). Recreate the pre-020
        // CHECK so this test can still plant a leftover agreement seed.
        yield* sql`PRAGMA foreign_keys = OFF`;
        yield* sql`DROP TRIGGER IF EXISTS exodus_persona_versions_immutable`;
        yield* sql`DROP INDEX IF EXISTS exodus_persona_versions_digest_idx`;
        yield* sql`DROP INDEX IF EXISTS exodus_persona_versions_path_idx`;
        yield* sql`DROP TABLE exodus_persona_versions`;
        yield* sql`
          CREATE TABLE exodus_persona_versions (
            owner_kind TEXT NOT NULL CHECK (owner_kind IN ('product', 'user', 'bot')),
            owner_id TEXT NOT NULL,
            document_kind TEXT NOT NULL CHECK (
              document_kind IN ('public_baseline', 'about_me', 'self_agreement', 'self_habits')
            ),
            revision INTEGER NOT NULL CHECK (revision >= 1),
            digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
            byte_length INTEGER NOT NULL CHECK (byte_length >= 0 AND byte_length <= 65536),
            char_length INTEGER NOT NULL CHECK (char_length >= 0),
            relative_path TEXT NOT NULL CHECK (
              length(relative_path) > 0
              AND instr(relative_path, '..') = 0
              AND instr(relative_path, char(0)) = 0
            ),
            created_at TEXT NOT NULL,
            trigger_source TEXT NOT NULL CHECK (
              trigger_source IN (
                'seed', 'user_edit', 'bot_self_agreement', 'bot_self_habits',
                'user_revert', 'user_reset', 'product_release'
              )
            ),
            source_ref TEXT,
            previous_revision INTEGER CHECK (previous_revision IS NULL OR previous_revision >= 1),
            PRIMARY KEY (owner_kind, owner_id, document_kind, revision),
            CHECK (
              (document_kind = 'public_baseline' AND owner_kind = 'product' AND owner_id = ''
                AND trigger_source = 'product_release')
              OR (document_kind = 'about_me' AND owner_kind = 'user' AND owner_id = ''
                AND trigger_source IN ('user_edit', 'user_revert', 'user_reset'))
              OR (document_kind = 'self_agreement' AND owner_kind = 'bot' AND length(owner_id) > 0
                AND trigger_source IN ('seed', 'bot_self_agreement', 'user_revert', 'user_reset'))
              OR (document_kind = 'self_habits' AND owner_kind = 'bot' AND length(owner_id) > 0
                AND trigger_source IN ('bot_self_habits', 'user_revert', 'user_reset'))
            ),
            CHECK (previous_revision IS NULL OR previous_revision < revision)
          ) STRICT
        `;
        yield* sql`
          CREATE INDEX exodus_persona_versions_digest_idx
          ON exodus_persona_versions (owner_kind, owner_id, document_kind, digest)
        `;
        yield* sql`
          CREATE INDEX exodus_persona_versions_path_idx
          ON exodus_persona_versions (relative_path)
        `;
        yield* sql`
          CREATE TRIGGER exodus_persona_versions_immutable
          BEFORE UPDATE ON exodus_persona_versions
          BEGIN
            SELECT RAISE(ABORT, 'Persona versions are immutable');
          END
        `;
        yield* sql`PRAGMA foreign_keys = ON`;

        const digest = "a".repeat(64);
        yield* sql`
          INSERT INTO exodus_persona_versions (
            owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
            relative_path, created_at, trigger_source, previous_revision
          ) VALUES (
            'bot', 'bot-legacy', 'self_agreement', 1, ${digest}, 4, 4,
            ${`bot/bot-legacy/self_agreement/${digest}`}, ${now}, 'seed', NULL
          )
        `;
        yield* sql`
          INSERT INTO exodus_persona_pointers (
            owner_kind, owner_id, document_kind, current_revision, updated_at
          ) VALUES ('bot', 'bot-legacy', 'self_agreement', 1, ${now})
        `;

        yield* runMigrations();

        const migrated = yield* sql<{ documentKind: string; triggerSource: string }>`
          SELECT document_kind AS documentKind, trigger_source AS triggerSource
          FROM exodus_persona_versions
          WHERE owner_id = 'bot-legacy' AND document_kind = 'self_agreement' AND revision = 1
        `;
        assert.deepStrictEqual(migrated, [
          { documentKind: "self_agreement", triggerSource: "bot_self_agreement" },
        ]);

        // Post-020 accepts cognitive seeds on self_habits and forbids them on self_agreement.
        yield* sql`
          INSERT INTO exodus_persona_versions (
            owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
            relative_path, created_at, trigger_source, previous_revision
          ) VALUES (
            'bot', 'bot-new', 'self_habits', 1, ${digest}, 4, 4,
            ${`bot/bot-new/self_habits/${digest}`}, ${now}, 'seed', NULL
          )
        `;
        const agreementSeedError = yield* sql`
          INSERT INTO exodus_persona_versions (
            owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
            relative_path, created_at, trigger_source, previous_revision
          ) VALUES (
            'bot', 'bot-new', 'self_agreement', 1, ${digest}, 4, 4,
            ${`bot/bot-new/self_agreement/${digest}`}, ${now}, 'seed', NULL
          )
        `.pipe(Effect.flip);
        assert.isDefined(agreementSeedError);
        assert.deepEqual(yield* sql`PRAGMA foreign_key_check`, []);
      }).pipe(Effect.provide(sqlite)),
  );

  it.effect("backfills a self_habits cognitive seed for existing bots after upgrade", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 19 });
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot-existing', 'Mint', 'sage', 'active', 1, ${now}, ${now})
      `;
      yield* runMigrations();
      const seeded = yield* sql<{
        triggerSource: string;
        revision: number;
        currentRevision: number | null;
      }>`
        SELECT v.trigger_source AS triggerSource, v.revision,
               p.current_revision AS currentRevision
        FROM exodus_persona_versions v
        JOIN exodus_persona_pointers p
          ON p.owner_kind = v.owner_kind
         AND p.owner_id = v.owner_id
         AND p.document_kind = v.document_kind
        WHERE v.owner_id = 'bot-existing' AND v.document_kind = 'self_habits'
      `;
      assert.deepStrictEqual(seeded, [{ triggerSource: "seed", revision: 1, currentRevision: 1 }]);
    }).pipe(Effect.provide(personaSqlite)),
  );

  it.effect("does not overwrite an existing self_habits version or seed a deleted bot", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 19 });
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot-kept', 'Kept', 'sage', 'active', 1, ${now}, ${now})
      `;
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, deletion_barrier_at, version, created_at, updated_at
        ) VALUES ('bot-deleted', 'Gone', 'sage', 'deleted', ${now}, 1, ${now}, ${now})
      `;
      const digest = "c".repeat(64);
      yield* sql`
        INSERT INTO exodus_persona_versions (
          owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
          relative_path, created_at, trigger_source, previous_revision
        ) VALUES (
          'bot', 'bot-kept', 'self_habits', 1, ${digest}, 4, 4,
          ${`bot/bot-kept/self_habits/${digest}`}, ${now}, 'bot_self_habits', NULL
        )
      `;
      yield* runMigrations();
      const kept = yield* sql<{ triggerSource: string; digest: string }>`
        SELECT trigger_source AS triggerSource, digest
        FROM exodus_persona_versions
        WHERE owner_id = 'bot-kept' AND document_kind = 'self_habits'
      `;
      const deleted = yield* sql<{ count: number }>`
        SELECT COUNT(*) AS count FROM exodus_persona_versions
        WHERE owner_id = 'bot-deleted' AND document_kind = 'self_habits'
      `;
      assert.deepStrictEqual(kept, [{ triggerSource: "bot_self_habits", digest }]);
      assert.strictEqual(deleted[0]?.count, 0);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect("writes the backfilled self_habits blob under the server state directory", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 19 });
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot-blob', 'Blob', 'sage', 'active', 1, ${now}, ${now})
      `;
      yield* runMigrations();
      const seeded = yield* sql<{ relativePath: string }>`
        SELECT relative_path AS relativePath
        FROM exodus_persona_versions
        WHERE owner_id = 'bot-blob' AND document_kind = 'self_habits'
      `;
      assert.lengthOf(seeded, 1);
      assert.isTrue(
        yield* fs.exists(path.join(config.stateDir, PERSONA_DIRECTORY, seeded[0]!.relativePath)),
      );
    }).pipe(Effect.provide(personaSqlite)),
  );

  it.effect("lets a 003-only database accept a self_habits seed insert", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 3 });
      const digest = "b".repeat(64);
      yield* sql`
        INSERT INTO exodus_persona_versions (
          owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
          relative_path, created_at, trigger_source, previous_revision
        ) VALUES (
          'bot', 'bot-003', 'self_habits', 1, ${digest}, 4, 4,
          ${`bot/bot-003/self_habits/${digest}`}, ${now}, 'seed', NULL
        )
      `;
      const agreementSeedError = yield* sql`
        INSERT INTO exodus_persona_versions (
          owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
          relative_path, created_at, trigger_source, previous_revision
        ) VALUES (
          'bot', 'bot-003', 'self_agreement', 1, ${digest}, 4, 4,
          ${`bot/bot-003/self_agreement/${digest}`}, ${now}, 'seed', NULL
        )
      `.pipe(Effect.flip);
      assert.isDefined(agreementSeedError);
      const rows = yield* sql<{ documentKind: string; triggerSource: string }>`
        SELECT document_kind AS documentKind, trigger_source AS triggerSource
        FROM exodus_persona_versions
        WHERE owner_id = 'bot-003'
      `;
      assert.deepStrictEqual(rows, [{ documentKind: "self_habits", triggerSource: "seed" }]);
    }).pipe(Effect.provide(sqlite)),
  );

  it.effect(
    "seeds a bot that existed after original 020 was recorded without a self_habits row",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA foreign_keys = ON`;
        yield* runMigrations({ toMigrationInclusive: 19 });
        yield* sql`
          INSERT INTO exodus_bots (
            bot_id, name, identity_color, lifecycle, version, created_at, updated_at
          ) VALUES
            ('bot-recorded-020', 'Mint', 'sage', 'active', 1, ${now}, ${now}),
            ('bot-kept-020', 'Kept', 'sage', 'active', 1, ${now}, ${now})
        `;
        const keptDigest = "d".repeat(64);
        yield* sql`
          INSERT INTO exodus_persona_versions (
            owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
            relative_path, created_at, trigger_source, previous_revision
          ) VALUES (
            'bot', 'bot-kept-020', 'self_habits', 1, ${keptDigest}, 4, 4,
            ${`bot/bot-kept-020/self_habits/${keptDigest}`}, ${now}, 'bot_self_habits', NULL
          )
        `;
        yield* sql`
          INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (20, 'PersonaSelfHabitsSeed')
        `;
        const beforeUpgrade = yield* sql<{ count: number }>`
          SELECT COUNT(*) AS count FROM exodus_persona_versions
          WHERE owner_id = 'bot-recorded-020' AND document_kind = 'self_habits'
        `;
        assert.strictEqual(beforeUpgrade[0]?.count, 0);

        assert.deepStrictEqual(yield* runMigrations(), [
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

        const seeded = yield* sql<{
          triggerSource: string;
          revision: number;
          currentRevision: number | null;
        }>`
          SELECT v.trigger_source AS triggerSource, v.revision,
                 p.current_revision AS currentRevision
          FROM exodus_persona_versions v
          JOIN exodus_persona_pointers p
            ON p.owner_kind = v.owner_kind
           AND p.owner_id = v.owner_id
           AND p.document_kind = v.document_kind
          WHERE v.owner_id = 'bot-recorded-020' AND v.document_kind = 'self_habits'
        `;
        assert.deepStrictEqual(seeded, [
          { triggerSource: "seed", revision: 1, currentRevision: 1 },
        ]);
        const kept = yield* sql<{ triggerSource: string; digest: string }>`
          SELECT trigger_source AS triggerSource, digest
          FROM exodus_persona_versions
          WHERE owner_id = 'bot-kept-020' AND document_kind = 'self_habits'
        `;
        assert.deepStrictEqual(kept, [{ triggerSource: "bot_self_habits", digest: keptDigest }]);
      }).pipe(Effect.provide(personaSqlite)),
  );
});
