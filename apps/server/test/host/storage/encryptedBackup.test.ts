import { pairingCredentialDigest } from "../../../src/access/session/crypto/pairingCredentialDigest.ts";
// @effect-diagnostics nodeBuiltinImport:off -- an independent SQLite writer must run during synchronous VACUUM INTO.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import * as NodeWorkerThreads from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@exodus/shared/Net";
import { Command } from "effect/cli";
import * as TestConsole from "effect/testing/TestConsole";
import { makeBackupCommand } from "../../../src/transport/cli/commands/backup.ts";
import { openArchive } from "../../../src/platform/sqlite/backup/credentials.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import {
  BUILD_MIGRATION_HEAD,
  layerSqliteMigrator,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import { layerDatabaseOwnershipLock } from "../../../src/host/connection/service/serverOwnership.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import {
  createBackup,
  restoreBackup,
  verifyBackup,
} from "../../../src/platform/sqlite/backup/BackupRestore.ts";

const database = (base: string) => NodePath.join(base, "userdata", "statev2.sqlite");
const stores = (base: string) =>
  Sqlite.layerFromPath(database(base)).pipe(
    Layer.provide(layerSqliteMigrator),
    Layer.provide(ServerConfig.layerTest(base, base)),
  );

const at = "2026-01-01T00:00:00.000Z";
const layout = '{"layout":{"root":"main"},"viewOverrides":{}}';
const persona = "Keep a journal.";
const seed = Effect.fn("EncryptedBackup.seed")(function* (base: string, project: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  yield* sql`INSERT INTO exodus_bots
    (bot_id,name,identity_color,lifecycle,is_main,version,created_at,updated_at)
    VALUES ('ada','Ada','#336699','active',1,1,${at},${at})`;
  yield* sql`INSERT INTO exodus_personal_read_folders(scope_id,environment_id,bot_id,root_path,device,inode,birthtime,status,revision,created_at,updated_at)
    VALUES('personal-fixture','former-host','ada','/fixture/ordinary','1','2',123,'active',1,${at},${at})`;
  yield* sql`INSERT INTO exodus_persona_versions
    (owner_kind,owner_id,document_kind,revision,digest,byte_length,char_length,relative_path,created_at,trigger_source)
    VALUES ('bot','ada','self_habits',1,${NodeCrypto.createHash("sha256").update(persona).digest("hex")},
    ${persona.length},${persona.length},'ada.md',${at},'seed')`;
  yield* sql`INSERT INTO exodus_persona_pointers VALUES ('bot','ada','self_habits',1,${at})`;
  yield* sql`INSERT INTO exodus_conversations
    (conversation_id,kind,bot_id,version,created_at,updated_at)
    VALUES ('main','main','ada',1,${at},${at})`;
  yield* sql`INSERT INTO exodus_execution_bindings(binding_id,conversation_id,bot_id,kind,generation,project_id,cwd,thread_id,status,version,created_at,updated_at)
    VALUES('personal-binding','main','ada','bot_main',1,NULL,'/fixture/scratch','personal-thread','valid',1,${at},${at})`;
  yield* sql`INSERT INTO exodus_binding_personal_read_dependencies(scope_id,binding_id,scope_revision,recorded_at)
    VALUES('personal-fixture','personal-binding',1,${at})`;

  yield* sql`INSERT INTO exodus_messages
    (message_id,thread_id,role,streaming,created_at,updated_at,payload_json,search_text)
    VALUES ('msg','main','user',0,${at},${at},'{"text":"hello"}','hello')`;
  yield* sql`INSERT INTO exodus_space_layout VALUES ('source',1,${layout},${at})`;
  yield* sql`INSERT INTO exodus_observation_subscriptions
    (subscription_id,source_kind,target_key,credential_scope_key,filter_digest,owner_kind,owner_id,status,version,created_at,updated_at)
    VALUES ('daily','schedule','daily','scope','digest','user_private','user','active',1,${at},${at})`;
  yield* sql`INSERT INTO exodus_observation_cursors
    (subscription_id,cursor_value,coverage_mode,last_sync_at,version)
    VALUES ('daily','cursor-7','full_catchup',${at},1)`;
  yield* sql`INSERT INTO exodus_projects
    (project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES ('project','Project',${project},'[]',${at},${at})`;
  yield* sql`INSERT INTO auth_pairing_links (id,credential_digest,method,scopes,subject,created_at,expires_at)
    VALUES ('link',${pairingCredentialDigest("secret")},'pair','[]','user',${at},${at})`;
  yield* sql`INSERT INTO auth_sessions (session_id,subject,scopes,method,issued_at,expires_at)
    VALUES ('session','user','[]','pair',${at},${at})`;
  yield* sql`INSERT INTO auth_connect_devices (proof_key_thumbprint,approved_at) VALUES ('device',${at})`;
  for (const [file, body] of [
    ["userdata/environment-id", "source"],
    ["userdata/persona/ada.md", persona],
    ["userdata/secrets/server-signing-key.bin", "signing"],
    ["userdata/secrets/token.bin", "token"],
    ["pi/agent/auth.json", '{"token":"secret"}'],
  ] as const) {
    yield* fs.makeDirectory(NodePath.join(base, file, ".."), { recursive: true });
    yield* fs.writeFileString(NodePath.join(base, file), body);
  }
});

// Both versions advance in a single commit. A torn snapshot cannot satisfy the readback.
const writer = `
  const { parentPort, workerData } = require("node:worker_threads");
  const db = new (require("node:sqlite").DatabaseSync)(workerData.path);
  const commits = new Int32Array(workerData.progress);
  db.exec("PRAGMA busy_timeout=5000");
  for (;;) {
    db.exec("BEGIN IMMEDIATE; UPDATE exodus_space_layout SET revision=revision+1; UPDATE exodus_observation_cursors SET version=version+1; COMMIT");
    if (Atomics.add(commits, 0, 1) === 0) parentPort.postMessage("ready");
    Atomics.wait(commits, 0, Atomics.load(commits, 0), 2);
  }
`;

const readBack = Effect.fn("EncryptedBackup.readBack")(function* (base: string, project: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const scope = (yield* fs.readFileString(NodePath.join(base, "userdata/environment-id"))).trim();
  assert.notEqual(scope, "source");
  const [state] = yield* sql<{
    revision: number;
    version: number;
    document_json: string;
    cursor_value: string;
  }>`
    SELECT revision, version, document_json, cursor_value FROM exodus_space_layout
    CROSS JOIN exodus_observation_cursors WHERE scope_key=${scope} AND subscription_id='daily'`;
  assert.ok(state);
  assert.isAbove(state.revision, 1);
  assert.equal(state.version, state.revision);
  assert.equal(state.document_json, layout);
  assert.equal(state.cursor_value, "cursor-7");
  const [history] = yield* sql`SELECT name, payload_json, relative_path FROM exodus_bots b
    JOIN exodus_conversations c ON c.bot_id=b.bot_id
    JOIN exodus_messages m ON m.thread_id=c.conversation_id
    JOIN exodus_persona_pointers p ON p.owner_id=b.bot_id
    JOIN exodus_persona_versions v USING(owner_kind,owner_id,document_kind)
    WHERE b.bot_id='ada' AND v.revision=p.current_revision`;
  assert.deepEqual(history, {
    name: "Ada",
    payload_json: '{"text":"hello"}',
    relative_path: "ada.md",
  });
  assert.equal(yield* fs.readFileString(NodePath.join(base, "userdata/persona/ada.md")), persona);
  assert.deepEqual(
    yield* sql`SELECT workspace_root FROM exodus_projects WHERE project_id='project'`,
    [{ workspace_root: project }],
  );
  assert.isEmpty(
    yield* sql`SELECT id FROM auth_pairing_links UNION ALL SELECT session_id FROM auth_sessions
    UNION ALL SELECT proof_key_thumbprint FROM auth_connect_devices`,
  );
  assert.deepEqual(
    yield* sql`SELECT environment_id,status,revision FROM exodus_personal_read_folders WHERE scope_id='personal-fixture'`,
    [{ environment_id: "former-host", status: "revoked", revision: 2 }],
  );
  assert.deepEqual(
    yield* sql`SELECT b.status,b.invalidation_reason,d.scope_revision FROM exodus_execution_bindings b
      JOIN exodus_binding_personal_read_dependencies d USING(binding_id) WHERE b.binding_id='personal-binding'`,
    [{ status: "invalidated", invalidation_reason: "grant_revoked", scope_revision: 1 }],
  );
  for (const file of [
    "userdata/secrets/token.bin",
    "userdata/secrets/server-signing-key.bin",
    "pi/agent/auth.json",
  ]) {
    assert.isFalse(yield* fs.exists(NodePath.join(base, file)));
  }
});

const checkRemapGuidance = Effect.fn("EncryptedBackup.checkRemapGuidance")(function* (
  archive: string,
  passphrase: string,
  from: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const stage = yield* fs.makeTempDirectoryScoped();
  // Exercise the restore command without taking over the test runner's stdin.
  const plain = yield* Effect.promise(() => openArchive(archive, stage, passphrase));
  const run = Command.runWith(makeBackupCommand(BUILD_MIGRATION_HEAD), { version: "0.0.0" });
  yield* run(["restore", "--base-dir", NodePath.join(stage, "preview"), "--archive", plain]);
  const output = (yield* TestConsole.logLines).flat().map(String).join("\n");
  assert.include(output, "--remap /old=/new");
  assert.include(output, `project ${from}`);
}, Effect.scoped);

it.effect(
  "restores an encrypted live snapshot offline under a fresh identity and remapped project",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-portable-" });
      const source = NodePath.join(homeDir, "source");
      const baseDir = NodePath.join(homeDir, "destination");
      const from = NodePath.join(source, "checkout");
      const to = NodePath.join(homeDir, "new-checkout");
      for (const dir of [from, to, NodePath.join(homeDir, ".t3"), NodePath.join(homeDir, ".pi")]) {
        yield* fs.makeDirectory(dir, { recursive: true });
      }
      for (const dir of [".t3", ".pi"])
        yield* fs.writeFileString(NodePath.join(homeDir, dir, "sentinel"), dir);
      yield* seed(source, from).pipe(Effect.provide(stores(source)));
      const archivePath = NodePath.join(homeDir, "portable.exodus-backup.tar.gz");
      const options = {
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "fixture passphrase",
      };
      const progress = new Int32Array(new SharedArrayBuffer(4));
      const created = yield* Effect.acquireUseRelease(
        Effect.sync(
          () =>
            new NodeWorkerThreads.Worker(writer, {
              eval: true,
              workerData: { path: database(source), progress: progress.buffer },
            }),
        ),
        Effect.fn("EncryptedBackup.export")(function* (worker) {
          yield* Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                worker.once("message", () => resolve());
              }),
          );
          const start = Atomics.load(progress, 0);
          const result = yield* createBackup({
            ...options,
            baseDir: source,
            outputPath: archivePath,
            encryptArchive: true,
            purpose: "export",
          });
          assert.isAbove(Atomics.load(progress, 0), start);
          return result;
        }),
        (worker) => Effect.promise(() => worker.terminate()),
      );
      assert.isTrue(created.manifest.encrypted);
      assert.isFalse(created.manifest.credentialsIncluded);
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        assert.deepEqual(
          yield* sql`SELECT status,revision FROM exodus_personal_read_folders WHERE scope_id='personal-fixture'`,
          [{ status: "active", revision: 1 }],
        );
      }).pipe(Effect.provide(stores(source)));
      yield* fs.remove(source, { recursive: true });
      const input = { ...options, archivePath };
      const verified = yield* verifyBackup({ ...input, restorePreview: { remap: [] } });
      assert.isTrue(verified.valid);
      assert.isTrue(verified.manifest.encrypted);
      assert.deepInclude(verified.restorePreview?.projects[0], {
        originalPath: from,
        status: "missing",
      });
      assert.isFalse(yield* fs.exists(baseDir));
      yield* checkRemapGuidance(archivePath, options.passphrase, from);
      const restored = yield* restoreBackup({ ...input, baseDir, remap: [{ from, to }] });
      assert.isEmpty(restored.missingProjectPaths);
      yield* readBack(baseDir, to).pipe(Effect.provide(stores(baseDir)));

      const before = yield* fs.readFile(database(baseDir));
      const damaged = NodePath.join(homeDir, "damaged.tar.gz");
      const bytes = yield* fs.readFile(archivePath);
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 1;
      yield* fs.writeFile(damaged, bytes);
      for (const invalid of [
        { ...input, passphrase: "wrong" },
        { ...input, archivePath: damaged },
      ]) {
        assert.equal((yield* Effect.flip(verifyBackup(invalid))).code, "PASSPHRASE_REJECTED");
        assert.equal(
          (yield* Effect.flip(restoreBackup({ ...invalid, baseDir }))).code,
          "PASSPHRASE_REJECTED",
        );
        assert.isTrue(Buffer.from(before).equals(yield* fs.readFile(database(baseDir))));
        assert.equal(
          yield* fs.readFileString(NodePath.join(baseDir, "userdata/persona/ada.md")),
          persona,
        );
      }
      for (const dir of [".t3", ".pi"]) {
        assert.deepEqual(yield* fs.readDirectory(NodePath.join(homeDir, dir)), ["sentinel"]);
        assert.equal(yield* fs.readFileString(NodePath.join(homeDir, dir, "sentinel")), dir);
      }
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layerDatabaseOwnershipLock,
          NodeServices.layer,
          NetService.layer,
          TestConsole.layer,
        ),
      ),
    ),
);
