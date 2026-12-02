import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, Revision } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  migrationManifest,
  runMigrations,
} from "../src/composition/startup/migrations/Migrations.ts";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { runMigrateDevDb } from "./migrate-dev-db.ts";
import {
  blobRelativePath,
  personaRootFromStateDir,
  preparePersonaBody,
  sha256Hex,
} from "../src/bot/persona/storage/PersonaFiles.ts";
import { writePersonaBlob } from "../src/bot/persona/storage/PersonaBlobs.ts";
import { casPointer, insertVersion } from "../src/bot/persona/storage/PersonaStore.ts";
import {
  holdServerOwnershipLock,
  isServerOwnershipHeld,
} from "../src/host/connection/service/serverOwnership.ts";

const withDatabase = <A, E, R>(
  databasePath: string,
  effect: Effect.Effect<A, E, R | SqlClient.SqlClient>,
) => effect.pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

const insertPeerLink = (sql: SqlClient.SqlClient) => sql`INSERT INTO peer_environment_links
  (environment_id, secret_name, label, urls_json, access, linked_at, expires_at)
  VALUES ('environment-box', 'peer-link-box', 'Box', '["https://box.example"]', 'auto',
    '2026-08-01', '2027-08-01')`;

const createFixtureSource = Effect.fn("createMigrateDevDbFixtureSource")(function* (
  baseDir: string,
  toMigrationInclusive?: number,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stateDir = path.join(baseDir, "userdata");
  const databasePath = path.join(stateDir, "statev2.sqlite");
  yield* fs.makeDirectory(stateDir, { recursive: true });
  yield* withDatabase(
    databasePath,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive });

      const scripts = JSON.stringify([
        { id: "lint", name: "Lint", command: "vp lint", icon: "lint", runOnWorktreeCreate: false },
        {
          id: "teardown",
          name: "Teardown",
          command: "./teardown",
          icon: "configure",
          runOnWorktreeCreate: false,
          runOnSettle: true,
        },
      ]);
      yield* sql`INSERT INTO projection_projects
        (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
        VALUES
        ('project-kept', 'Kept', '/tmp/kept', ${scripts}, '2026-08-01', '2026-08-01', NULL),
        ('project-deleted', 'Deleted', '/tmp/deleted', '[]', '2026-08-01', '2026-08-02', '2026-08-02')`;

      const forkPayload =
        '{"lineage":{"parentThreadId":"stopped-thread","relationshipToParent":"fork","rootThreadId":"stopped-thread"}}';
      const subagentPayload =
        '{"lineage":{"parentThreadId":"subagent-parent","relationshipToParent":"subagent","rootThreadId":"subagent-parent"},"forkedFrom":{"type":"node","nodeId":"node-1"}}';
      const watchedPayload = JSON.stringify({
        pullRequests: [
          {
            host: "github.com",
            repository: "owner/repo",
            number: 7,
            url: "https://github.com/owner/repo/pull/7",
            source: "agent",
            linkedAt: "2026-08-01T00:00:00.000Z",
            snapshot: null,
            stack: null,
            watch: {
              startedAt: "2026-08-01T00:00:00.000Z",
              headSha: null,
              failedChecks: [],
              passed: false,
              passedChecks: [],
              remarksThrough: "2026-08-01T00:00:00.000Z",
              remarkIds: [],
              conflicting: false,
              wakes: 0,
            },
          },
        ],
      });
      const threads = [
        ["stopped-thread", "project-kept", "completed", watchedPayload, "2026-08-01"],
        ["fork-thread", "project-kept", "completed", forkPayload, "2026-08-02"],
        ["running-thread", "project-kept", "running", "{}", "2026-08-05"],
        ["settled-thread", "project-kept", "completed", '{"settledAt":"2026-08-01"}', "2026-08-05"],
        [
          "archived-thread",
          "project-kept",
          "completed",
          '{"archivedAt":"2026-08-01"}',
          "2026-08-05",
        ],
        [
          "limit-thread",
          "project-kept",
          "completed",
          '{"limitRecovery":{"autoResume":true}}',
          "2026-08-05",
        ],
        ["subagent-parent", "project-kept", "completed", "{}", "2026-08-05"],
        ["subagent-child", "project-kept", "completed", subagentPayload, "2026-08-05"],
        ["deleted-project-thread", "project-deleted", "completed", "{}", "2026-08-05"],
      ] as const;
      for (const [threadId, projectId, runStatus, payload, updatedAt] of threads) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
          VALUES (${threadId}, ${projectId}, ${threadId}, 'codex', 'full-access', 'default', '2026-08-01', ${updatedAt}, ${payload})`;
        yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES (${`run-${threadId}`}, ${threadId}, 1, 'codex', ${runStatus}, '2026-08-01', '{}')`;
        yield* sql`INSERT INTO orchestration_events
          (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, actor_kind, payload_json, metadata_json, application_event_version)
          VALUES (${`event-${threadId}`}, 'thread', ${threadId}, 0, 'thread.created', '2026-08-01', 'user', '{}', '{}', 2)`;
      }
      yield* sql`INSERT INTO orchestration_v2_projection_provider_sessions
        (provider_session_id, thread_id, provider, status, updated_at, payload_json)
        VALUES ('session-shared', 'running-thread', 'codex', 'stopped', '2026-08-01', '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_session_bindings
        (provider_session_id, thread_id)
        VALUES ('session-shared', 'running-thread'), ('session-shared', 'stopped-thread')`;
      yield* sql`INSERT INTO orchestration_v2_projection_context_transfers
        (context_transfer_id, source_thread_id, target_thread_id, type, status, updated_at, payload_json)
        VALUES ('transfer-1', 'archived-thread', 'stopped-thread', 'provider_handoff', 'completed', '2026-08-01', '{}')`;
      yield* sql`INSERT INTO scheduled_tasks
        (task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
          model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
          created_at, updated_at, last_run_status, run_count)
        VALUES ('task-1', 'Nightly', 'Run it', 1, '{}', 'project-kept', '{}', '{}',
          'full-access', 'default', 'user', 'user', '2026-08-01', '2026-08-01', 'never', 0)`;
      yield* sql`INSERT INTO scheduled_task_webhook_replay_keys
        (task_id, replay_key, delivery_id, expires_at)
        VALUES ('task-1', 'replay-1', 'delivery-1', 1900000000000)`;
      yield* sql`INSERT INTO scheduled_task_webhook_pending
        (delivery_id, task_id, coalesce_key, due_at, task_json, request_json, delivery_ids_json)
        VALUES ('delivery-1', 'task-1', 'key-1', 1900000000000, '{}', '{}', '[]')`;
      yield* sql`INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
        VALUES ('session-1', 'user', '[]', 'pairing', '2026-08-01', '2027-08-01')`;
      yield* insertPeerLink(sql);
    }),
  );
  return databasePath;
});

const createPersonaFixtureSource = Effect.fn("createMigrateDevDbPersonaFixtureSource")(function* (
  baseDir: string,
) {
  const path = yield* Path.Path;
  const databasePath = yield* createFixtureSource(baseDir, 19);
  const stateDir = path.dirname(databasePath);
  const owner = { kind: "bot", botId: BotId.make("bot-snapshot-persona") } as const;
  const documentKind = "self_habits";
  const createdAt = "2026-12-02T00:00:00.000Z";
  const prepareBody = (content: string) =>
    preparePersonaBody(content).pipe(
      Effect.map((body) => ({
        body,
        relativePath: blobRelativePath(owner, documentKind, body.digest),
      })),
    );
  const earlier = yield* prepareBody("Earlier custom habits.");
  const current = yield* prepareBody("\uFEFFCustom habits — keep this revision.");
  const root = personaRootFromStateDir(path, stateDir);
  yield* withDatabase(
    databasePath,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES (${owner.botId}, 'Fixture', 'sage', 'active', 1, ${createdAt}, ${createdAt})
      `;
      yield* runMigrations({ personaSeedStateDir: stateDir });
      for (const [index, { body, relativePath }] of [earlier, current].entries()) {
        yield* writePersonaBlob({ ...body, files: { root, path }, relativePath, documentKind });
        assert.isTrue(
          yield* insertVersion({
            ...body,
            owner,
            documentKind,
            revision: Revision.make(index + 2),
            relativePath,
            createdAt,
            triggerSource: "bot_self_habits",
            sourceRef: null,
            previousRevision: Revision.make(index + 1),
          }),
        );
      }
      assert.isTrue(
        yield* casPointer({
          owner,
          documentKind,
          expectedRevision: Revision.make(1),
          nextRevision: Revision.make(3),
          updatedAt: createdAt,
        }),
      );
    }),
  );
  return { databasePath, root, ...current, earlier };
});

const migrationTestLayer = Layer.effect(
  HostProcess.HomeDirectory,
  FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-home-" })),
).pipe(Layer.provideMerge(NodeServices.layer));

it.layer(migrationTestLayer)("migrate-dev-db", (it) => {
  it.effect("keeps stopped and settled thread families and clears pending work", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-src-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-dest-" });
      const source = yield* createFixtureSource(sourceDir);

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );

      assert.equal(result.databasePath, path.join(destDir, "userdata", "statev2.sqlite"));
      const kept = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const threads = yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`;
          const events = yield* sql<{ stream_id: string }>`
            SELECT stream_id FROM orchestration_events ORDER BY stream_id`;
          const sessions = yield* sql<{ provider_session_id: string }>`
            SELECT provider_session_id FROM orchestration_v2_projection_provider_sessions`;
          const [pullRequest] = yield* sql<{ url: string | null; watch: string | null }>`
            SELECT
              json_extract(payload_json, '$.pullRequests[0].url') AS url,
              json_extract(payload_json, '$.pullRequests[0].watch') AS watch
            FROM orchestration_v2_projection_threads WHERE thread_id = 'stopped-thread'`;
          const [project] = yield* sql<{ scripts_json: string }>`
            SELECT scripts_json FROM projection_projects WHERE project_id = 'project-kept'`;
          const [leftovers] = yield* sql<{
            auth: number;
            tasks: number;
            webhooks: number;
            transfers: number;
            links: number;
          }>`
            SELECT
              (SELECT COUNT(*) FROM auth_sessions) AS auth,
              (SELECT COUNT(*) FROM scheduled_tasks) AS tasks,
              (SELECT COUNT(*) FROM scheduled_task_webhook_replay_keys) +
                (SELECT COUNT(*) FROM scheduled_task_webhook_pending) AS webhooks,
              (SELECT COUNT(*) FROM orchestration_v2_projection_context_transfers) AS transfers,
              (SELECT COUNT(*) FROM peer_environment_links) AS links`;
          return { threads, events, sessions, pullRequest, project, leftovers };
        }),
      );
      assert.deepStrictEqual(
        kept.threads.map((row) => row.thread_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
      assert.deepStrictEqual(
        kept.events.map((row) => row.stream_id),
        ["fork-thread", "settled-thread", "stopped-thread"],
      );
      assert.deepStrictEqual(
        kept.sessions.map((row) => row.provider_session_id),
        ["session-shared"],
      );
      assert.deepStrictEqual(
        kept.pullRequest,
        { url: "https://github.com/owner/repo/pull/7", watch: null },
        "copied pull request links keep their history but stop being watched",
      );
      assert.deepStrictEqual(
        JSON.parse(kept.project?.scripts_json ?? "[]"),
        [
          {
            id: "lint",
            name: "Lint",
            command: "vp lint",
            icon: "lint",
            runOnWorktreeCreate: false,
          },
          {
            id: "teardown",
            name: "Teardown",
            command: "./teardown",
            icon: "configure",
            runOnWorktreeCreate: false,
          },
        ],
        "copied project scripts stay listed but never run on settle in the original checkout",
      );
      assert.deepStrictEqual(kept.leftovers, {
        auth: 0,
        tasks: 0,
        webhooks: 0,
        transfers: 0,
        links: 0,
      });
    }),
  );

  it.effect("never copies an archived thread, and new events append after the source's", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-slice-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-slice-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      const [sourceSequence] = yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ seq: number }>`
            SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'`;
        }),
      );

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 100 },
        { sharedHome: sourceDir },
      );

      const copied = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const [archivedRows] = yield* sql<{ count: number }>`
            SELECT
              (SELECT COUNT(*) FROM orchestration_v2_projection_runs WHERE thread_id = 'archived-thread')
              + (SELECT COUNT(*) FROM orchestration_events WHERE stream_id = 'archived-thread')
              AS count`;
          const [sequence] = yield* sql<{ seq: number }>`
            SELECT seq FROM sqlite_sequence WHERE name = 'orchestration_events'`;
          return { archivedRows: archivedRows?.count, sequence: sequence?.seq };
        }),
      );
      assert.equal(copied.archivedRows, 0);
      assert.equal(copied.sequence, sourceSequence?.seq);
    }),
  );

  it.effect("skips a thread family larger than the per-project limit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-family-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-family-dest-" });
      const source = yield* createFixtureSource(sourceDir);

      // stopped-thread and its fork are 2 threads; settled-thread is 1.
      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 1 },
        { sharedHome: sourceDir },
      );
      const threads = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql<{ thread_id: string }>`
            SELECT thread_id FROM orchestration_v2_projection_threads`;
        }),
      );
      assert.deepStrictEqual(
        threads.map((row) => row.thread_id),
        ["settled-thread"],
      );
    }),
  );

  it.effect("finishes the baselines on a snapshot of an engine-only source", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createFixtureSource(sourceDir, 1);

      const result = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );
      assert.deepStrictEqual(
        result.executedMigrations,
        migrationManifest.slice(1).map(([id, name]) => `${id}_${name}`),
      );
    }),
  );

  it.effect.each([19, 20])(
    "writes upgraded persona seeds from migration %i to the destination",
    (head) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sourceDir = yield* fs.makeTempDirectoryScoped();
        const destDir = yield* fs.makeTempDirectoryScoped();
        const source = yield* createFixtureSource(sourceDir, head);
        yield* withDatabase(
          source,
          SqlClient.SqlClient.use(
            (sql) => sql`
        INSERT INTO exodus_bots (
          bot_id, name, identity_color, lifecycle, version, created_at, updated_at
        ) VALUES ('bot-snapshot-seed', 'Fixture', 'sage', 'active', 1, '2026-12-02', '2026-12-02')
      `,
          ),
        );

        const result = yield* runMigrateDevDb(
          { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
          { sharedHome: sourceDir },
        );
        const [seed] = yield* withDatabase(
          result.databasePath,
          SqlClient.SqlClient.use(
            (sql) => sql<{
              digest: string;
              relativePath: string;
            }>`
        SELECT v.digest, v.relative_path AS relativePath
        FROM exodus_persona_versions v
        JOIN exodus_persona_pointers p USING (owner_kind, owner_id, document_kind)
        WHERE v.owner_kind = 'bot' AND v.owner_id = 'bot-snapshot-seed'
          AND v.document_kind = 'self_habits' AND v.revision = p.current_revision
      `,
          ),
        );
        assert.isDefined(seed);
        const destinationPersona = personaRootFromStateDir(path, path.dirname(result.databasePath));
        assert.equal(
          sha256Hex(yield* fs.readFile(path.join(destinationPersona, seed.relativePath))),
          seed.digest,
        );
        assert.isFalse(yield* fs.exists(personaRootFromStateDir(path, path.dirname(source))));
      }),
  );

  it.effect("copies an already current persona snapshot and preserves its custom revision", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const copy = runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );
      const result = yield* copy;
      assert.deepStrictEqual(result.executedMigrations, []);
      const unrelated = path.join(path.dirname(result.databasePath), "unrelated.txt");
      yield* fs.writeFileString(unrelated, "Retain on snapshot retry");
      const retry = yield* copy;
      assert.equal(retry.databasePath, result.databasePath);
      assert.equal(yield* fs.readFileString(unrelated), "Retain on snapshot retry");
      const rows = yield* withDatabase(
        result.databasePath,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          assert.isEmpty(yield* sql`PRAGMA foreign_key_check`);
          assert.deepStrictEqual(yield* sql`PRAGMA journal_mode`, [{ journal_mode: "wal" }]);
          return yield* sql<{
            revision: number;
            currentRevision: number;
            digest: string;
            relativePath: string;
          }>`
            SELECT v.revision, p.current_revision AS currentRevision,
                   v.digest, v.relative_path AS relativePath
            FROM exodus_persona_versions v
            JOIN exodus_persona_pointers p USING (owner_kind, owner_id, document_kind)
            WHERE v.document_kind = 'self_habits'
            ORDER BY v.revision
          `;
        }),
      );
      assert.lengthOf(rows, 3);
      assert.deepStrictEqual(rows[2], {
        revision: 3,
        currentRevision: 3,
        digest: source.body.digest,
        relativePath: source.relativePath,
      });
      const destinationRoot = personaRootFromStateDir(path, path.dirname(result.databasePath));
      for (const row of rows) {
        const target = yield* fs.readFile(path.join(destinationRoot, row.relativePath));
        assert.equal(sha256Hex(target), row.digest);
        assert.deepStrictEqual(
          target,
          yield* fs.readFile(path.join(source.root, row.relativePath)),
        );
      }
    }),
  );

  it.effect.each(["missing", "tampered"] as const)(
    "cleans up an unpublished snapshot when a source persona blob is %s",
    (anomaly) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const sourceDir = yield* fs.makeTempDirectoryScoped();
        const destDir = yield* fs.makeTempDirectoryScoped();
        const source = yield* createPersonaFixtureSource(sourceDir);
        const blobPath = path.join(source.root, source.relativePath);
        if (anomaly === "missing") yield* fs.remove(blobPath);
        else yield* fs.writeFileString(blobPath, "Unexpected source bytes");

        const error = yield* runMigrateDevDb(
          { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
          { sharedHome: sourceDir },
        ).pipe(Effect.flip);
        assert.equal(error._tag, "MigrateDevDbPhaseError");
        assert.nestedPropertyVal(error, "cause.anomaly", anomaly);
        assert.deepStrictEqual(yield* fs.readDirectory(path.join(destDir, "userdata")), []);
      }),
  );

  it.effect("preflights the last persona conflict before publishing any new blobs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const sourceBefore = yield* fs.readFile(source.databasePath);
      const destination = yield* createFixtureSource(destDir);
      const destinationBefore = yield* fs.readFile(destination);
      const destinationState = path.dirname(destination);
      const conflicting = path.join(
        personaRootFromStateDir(path, destinationState),
        source.relativePath,
      );
      yield* fs.makeDirectory(path.dirname(conflicting), { recursive: true });
      yield* fs.writeFileString(conflicting, "Keep this file");
      const unrelated = path.join(destinationState, "unrelated.txt");
      yield* fs.writeFileString(unrelated, "Keep this too");

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbPhaseError");
      assert.nestedPropertyVal(error, "cause.anomaly", "tampered");
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
      assert.deepStrictEqual(yield* fs.readFile(source.databasePath), sourceBefore);
      assert.equal(yield* fs.readFileString(conflicting), "Keep this file");
      assert.equal(yield* fs.readFileString(unrelated), "Keep this too");
      assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(conflicting)), [
        source.body.digest,
      ]);
      assert.deepStrictEqual((yield* fs.readDirectory(destinationState)).sort(), [
        "persona",
        "statev2.sqlite",
        "unrelated.txt",
      ]);
      yield* fs.remove(conflicting);
      yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      );
      const copied = yield* fs.readDirectory(path.dirname(conflicting));
      assert.lengthOf(copied, 3);
      assert.includeMembers(copied, [source.earlier.body.digest, source.body.digest]);
      assert.deepStrictEqual(yield* fs.readFile(source.databasePath), sourceBefore);
      assert.equal(yield* fs.readFileString(unrelated), "Keep this too");
    }),
  );

  it.effect.each([
    { swap: false, name: "an unchanged target" },
    { swap: true, name: "a concurrently replaced file" },
  ] as const)("rolls back a failed SQLite installation with $name", ({ swap }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const destination = yield* createFixtureSource(destDir);
      const destinationBefore = yield* fs.readFile(destination);
      const destinationState = path.dirname(destination);
      const root = personaRootFromStateDir(path, destinationState);
      const preexisting = path.join(root, source.earlier.relativePath);
      const current = path.join(root, source.relativePath);
      yield* fs.makeDirectory(path.dirname(preexisting), { recursive: true });
      yield* fs.copyFile(path.join(source.root, source.earlier.relativePath), preexisting);
      const preexistingBefore = yield* fs.readFile(preexisting);
      const failInstall = FileSystem.FileSystem.of({
        ...fs,
        rename: (from, to) =>
          to === destination
            ? Effect.gen(function* () {
                assert.lengthOf(yield* fs.readDirectory(path.dirname(preexisting)), 3);
                if (swap) {
                  yield* fs.remove(current);
                  // Identical bytes with a different inode are still someone else's file.
                  yield* fs.copyFile(path.join(source.root, source.relativePath), current);
                }
                yield* fs.rename(path.join(path.dirname(from), "missing.sqlite"), to);
              })
            : fs.rename(from, to),
      });
      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.provideService(FileSystem.FileSystem, failInstall), Effect.flip);
      assert.equal(error._tag, "MigrateDevDbPhaseError");
      assert.propertyVal(error, "phase", "compact");
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
      assert.deepStrictEqual(yield* fs.readFile(preexisting), preexistingBefore);
      assert.sameMembers(
        yield* fs.readDirectory(path.dirname(preexisting)),
        swap ? [source.earlier.body.digest, source.body.digest] : [source.earlier.body.digest],
      );
      if (swap) {
        assert.deepStrictEqual(
          yield* fs.readFile(current),
          yield* fs.readFile(path.join(source.root, source.relativePath)),
        );
      }
    }),
  );

  it.effect("retains published blobs that the installed database still references", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const destination = yield* createPersonaFixtureSource(destDir);
      const destinationBefore = yield* fs.readFile(destination.databasePath);
      const current = path.join(destination.root, destination.relativePath);
      yield* fs.remove(current);
      const failInstall = FileSystem.FileSystem.of({
        ...fs,
        rename: (from, to) =>
          fs.rename(
            to === destination.databasePath
              ? path.join(path.dirname(from), "missing.sqlite")
              : from,
            to,
          ),
      });
      yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.provideService(FileSystem.FileSystem, failInstall), Effect.flip);
      assert.deepStrictEqual(yield* fs.readFile(destination.databasePath), destinationBefore);
      assert.deepStrictEqual(
        yield* fs.readFile(current),
        yield* fs.readFile(path.join(source.root, source.relativePath)),
      );
    }),
  );

  it.effect("rolls back new links if a conflict appears after preflight", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const destination = yield* createFixtureSource(destDir);
      const destinationBefore = yield* fs.readFile(destination);
      const stateDir = path.dirname(destination);
      const runtimeFile = path.join(stateDir, "server-runtime.json");
      const last = path.join(personaRootFromStateDir(path, stateDir), source.relativePath);
      let injected = false;
      const addConflict = FileSystem.FileSystem.of({
        ...fs,
        exists: (filename) =>
          Effect.gen(function* () {
            if (!injected && filename === destination && isServerOwnershipHeld(runtimeFile)) {
              injected = true;
              yield* fs.makeDirectory(path.dirname(last), { recursive: true });
              yield* fs.writeFileString(last, "File added by another process");
            }
            return yield* fs.exists(filename);
          }),
      });
      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.provideService(FileSystem.FileSystem, addConflict), Effect.flip);
      assert.isTrue(injected);
      assert.nestedPropertyVal(error, "cause.anomaly", "tampered");
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
      assert.equal(yield* fs.readFileString(last), "File added by another process");
      assert.deepStrictEqual(yield* fs.readDirectory(path.dirname(last)), [source.body.digest]);
    }),
  );

  it.effect("does not publish while the server ownership lock is held", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped();
      const destDir = yield* fs.makeTempDirectoryScoped();
      const source = yield* createPersonaFixtureSource(sourceDir);
      const destination = yield* createFixtureSource(destDir);
      const destinationBefore = yield* fs.readFile(destination);
      const stateDir = path.dirname(destination);
      yield* holdServerOwnershipLock(path.join(stateDir, "server-runtime.json"));
      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: source.databasePath, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "ServerAlreadyRunningError");
      assert.isFalse(yield* fs.exists(personaRootFromStateDir(path, stateDir)));
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
    }),
  );

  it.effect("refuses a source whose migration history clashes with this checkout", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-clash-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-clash-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      yield* withDatabase(
        source,
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`UPDATE effect_sql_migrations SET name = 'OtherBuildMigration'
            WHERE migration_id = 1`;
        }),
      );

      const destination = yield* createFixtureSource(destDir);
      const sourceBefore = yield* fs.readFile(source);
      const destinationBefore = yield* fs.readFile(destination);

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 2 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbSourceSchemaError");
      assert.include(error.message, "1_EngineBaselineV2 (recorded: OtherBuildMigration)");
      assert.deepStrictEqual(yield* fs.readFile(source), sourceBefore);
      assert.deepStrictEqual(yield* fs.readFile(destination), destinationBefore);
    }),
  );

  it.effect("refuses while a dev server holds the destination", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-busy-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-busy-dest-" });
      const source = yield* createFixtureSource(sourceDir);
      const stateDir = path.join(destDir, "userdata");
      yield* fs.makeDirectory(stateDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(stateDir, "server-runtime.json"),
        `{"version":1,"pid":${process.pid}}`,
      );

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbServerRunningError");
      if (error._tag === "MigrateDevDbServerRunningError") {
        assert.equal(error.pid, process.pid);
      }
    }),
  );

  it.effect("refuses a source that resolves to a destination path", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sharedDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-overlap-" });
      const destDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-overlap-dest-" });
      const leftoverSnapshot = path.join(destDir, "userdata", "statev2.sqlite.migrate-dev-db-tmp");
      yield* fs.makeDirectory(path.dirname(leftoverSnapshot), { recursive: true });
      yield* fs.writeFileString(leftoverSnapshot, "not a real db");

      const error = yield* runMigrateDevDb(
        { baseDir: destDir, source: leftoverSnapshot, projects: 5, threadsPerProject: 10 },
        { sharedHome: sharedDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbSourceIsDestinationError");
      assert.equal(yield* fs.exists(leftoverSnapshot), true);
    }),
  );

  it.effect("refuses to rebuild the shared home", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sourceDir = yield* fs.makeTempDirectoryScoped({ prefix: "migrate-dev-db-shared-" });
      const source = yield* createFixtureSource(sourceDir);

      const error = yield* runMigrateDevDb(
        { baseDir: sourceDir, source, projects: 5, threadsPerProject: 10 },
        { sharedHome: sourceDir },
      ).pipe(Effect.flip);
      assert.equal(error._tag, "MigrateDevDbSharedHomeError");
    }),
  );

  it.effect("refuses both live homes and accepts an isolated migration destination", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* HostProcess.HomeDirectory;
      yield* createFixtureSource(path.join(home, ".exodus"));
      const input = { projects: 5, threadsPerProject: 2 };
      for (const name of [".exodus", ".t3"]) {
        const baseDir = path.join(home, name);
        const child = path.join(baseDir, "missing-child");
        for (const destination of [baseDir, child]) {
          const error = yield* runMigrateDevDb({
            ...input,
            baseDir: destination,
          }).pipe(Effect.flip);
          assert.equal(error._tag, "MigrateDevDbSharedHomeError");
        }
        assert.isFalse(yield* fs.exists(child));
      }
      const isolated = yield* runMigrateDevDb({
        ...input,
        baseDir: path.join(home, ".exodus-worktree"),
      });
      assert.isTrue(yield* fs.exists(isolated.databasePath));
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "refuses a linked destination, missing descendant, or database file under a live home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* HostProcess.HomeDirectory;
        const source = path.join(home, "linked-destination-source.sqlite");
        yield* fs.writeFileString(source, "source should never be opened");
        const upstream = path.join(home, "upstream-state-root");
        const upstreamState = path.join(upstream, "userdata");
        const upstreamDatabase = path.join(upstreamState, "statev2.sqlite");
        yield* fs.makeDirectory(upstreamState, { recursive: true });
        yield* fs.symlink(upstream, path.join(home, ".t3"));
        yield* fs.writeFileString(upstreamDatabase, "upstream database fixture");
        const alias = path.join(home, "linked-home");
        const linkedState = path.join(home, "linked-state");
        const linkedDatabase = path.join(home, "linked-database");
        yield* fs.makeDirectory(linkedState);
        yield* fs.makeDirectory(path.join(linkedDatabase, "userdata"), { recursive: true });
        yield* fs.symlink(upstream, alias);
        yield* fs.symlink(upstreamState, path.join(linkedState, "userdata"));
        yield* fs.symlink(
          upstreamDatabase,
          path.join(linkedDatabase, "userdata", "statev2.sqlite"),
        );

        for (const baseDir of [
          alias,
          path.join(alias, "missing-child"),
          path.join(upstream, "missing-child"),
          linkedState,
          linkedDatabase,
        ]) {
          const error = yield* runMigrateDevDb({
            baseDir,
            source,
            projects: 5,
            threadsPerProject: 2,
          }).pipe(Effect.flip);
          assert.equal(error._tag, "MigrateDevDbSharedHomeError");
        }
        assert.equal(yield* fs.readFileString(upstreamDatabase), "upstream database fixture");
        assert.isFalse(yield* fs.exists(path.join(upstream, "missing-child")));
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "refuses a direct or aliased upstream database as a migration source",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.makeTempDirectoryScoped();
        const upstream = path.join(home, "upstream");
        const source = yield* createFixtureSource(upstream);
        const baseDir = path.join(home, "destination");
        const alias = path.join(home, "source-alias.sqlite");
        yield* fs.symlink(upstream, path.join(home, ".t3"));
        yield* fs.symlink(source, alias);

        for (const candidate of [
          path.join(home, ".t3", "userdata", "statev2.sqlite"),
          source,
          alias,
        ]) {
          const error = yield* runMigrateDevDb({
            source: candidate,
            baseDir,
            projects: 5,
            threadsPerProject: 2,
          }).pipe(Effect.provideService(HostProcess.HomeDirectory, home), Effect.flip);
          assert.equal(error._tag, "MigrateDevDbUpstreamSourceError");
        }
        assert.isFalse(yield* fs.exists(baseDir));
      }),
  );
});
