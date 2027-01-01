import { pairingCredentialDigest } from "../../../src/access/session/crypto/pairingCredentialDigest.ts";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { documentDirectory } from "../../../src/platform/filesystem/documentPath.ts";
import { BotId } from "@exodus/contracts/protocol/identity";
import { makeOfflineRestore } from "../../../src/platform/sqlite/backup/offlineRestore.ts";
import { makeBackupHistory } from "../../../src/platform/sqlite/backup/backupHistory.ts";
// @effect-diagnostics nodeBuiltinImport:off -- the backup test reads archive bytes and a live SQLite file.
// @effect-diagnostics globalTimers:off -- concurrent writes pause outside Effect so the snapshot can overlap them.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@exodus/shared/Net";
import { BACKUP_FORMAT_VERSION, BackupError } from "@exodus/contracts/host";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { Command } from "effect/cli";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import { vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  BUILD_MIGRATION_HEAD,
  layerSqliteMigrator,
} from "../../../src/composition/startup/migrations/Migrations.ts";
import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { decryptCredentialPackage } from "../../../src/platform/sqlite/backup/credentials.ts";
import {
  readArchive,
  readMember,
  writeArchive,
} from "../../../src/platform/sqlite/backup/archive.ts";
import {
  holdServerOwnershipLock,
  isServerOwnershipHeld,
  layerDatabaseOwnershipLock,
} from "../../../src/host/connection/service/serverOwnership.ts";
import {
  createBackup,
  restoreBackup as restoreBackupWithLock,
  salvageBackupDocument,
  verifyBackup,
} from "../../../src/platform/sqlite/backup/BackupRestore.ts";
import { integrityOk } from "../../../src/platform/sqlite/backup/snapshot.ts";
import { makeBackupCommand } from "../../../src/transport/cli/commands/backup.ts";
import { readBackupMigrationHead } from "../../../src/transport/ws/handlers/systemDevicePreviewHandlers.ts";

const restoreBackup = (input: Parameters<typeof restoreBackupWithLock>[0]) =>
  restoreBackupWithLock(input).pipe(Effect.provide(layerDatabaseOwnershipLock));

it.effect("fails closed before restore when ownership is not configured", () =>
  Effect.gen(function* () {
    const result = yield* restoreBackupWithLock({
      baseDir: "/unused-exodus-home",
      archivePath: "/unused-source.tar.gz",
      homeDir: "/unused-home",
      buildMigrationHead: BUILD_MIGRATION_HEAD,
    }).pipe(Effect.provideService(Sqlite.DatabaseOwnershipLock, undefined), Effect.flip);
    assert.equal(result.code, "RESTORE_FAILED");
    assert.match(result.detail, /ownership lock is not configured/);
  }),
);

it.effect(
  "reads the backup RPC migration head from the host registry and fails closed without it",
  () =>
    Effect.gen(function* () {
      const head = yield* readBackupMigrationHead().pipe(Effect.provide(layerSqliteMigrator));
      assert.equal(head, BUILD_MIGRATION_HEAD);
      const unavailable = yield* readBackupMigrationHead().pipe(
        Effect.provideService(Sqlite.SqliteMigrator, undefined),
        Effect.flip,
      );
      assert.equal(unavailable.code, "RESTORE_FAILED");
      assert.match(unavailable.detail, /Nothing was changed/);
    }),
);

let renameGate:
  | {
      readonly destinationDir: string;
      readonly statePath: string;
      wait: Promise<void>;
      readonly sawLock: boolean[];
      readonly entered: () => void;
    }
  | undefined;

let installFault:
  | { readonly destinationDir: string; readonly suffix: string; readonly code?: "EXDEV" }
  | undefined;
let rollbackFault: { readonly destinationDir: string; readonly suffix: string } | undefined;
let replaceEnoent: { readonly destinationDir: string } | undefined;
let archiveSwap:
  | { readonly archivePath: string; readonly replacementPath: string; seen: number; fired: boolean }
  | undefined;
let unreadableIdentity: string | undefined;
let recoveryDirectoryFault = false;
let recoveryDirectorySawPlaintext = false;
let attachmentCleanup: { directory: string; database: string; fired: boolean } | undefined;
const stagedRestoreRoots: string[] = [];

const databaseReplaceEnoent = (destination: unknown) => {
  const fault = replaceEnoent;
  if (fault === undefined) return false;
  if (
    !destinationMatches(destination, {
      destinationDir: fault.destinationDir,
      suffix: "/userdata/statev2.sqlite",
    })
  ) {
    return false;
  }
  replaceEnoent = undefined;
  return true;
};

const injectedEnoent = () =>
  Object.assign(new Error("injected database replace ENOENT"), { code: "ENOENT" });

const destinationMatches = (
  destination: unknown,
  fault: { destinationDir: string; suffix: string },
) => {
  const path = String(destination);
  return path.startsWith(`${fault.destinationDir}/`) && path.endsWith(fault.suffix);
};

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const rename = actual.rename;
  const copyFile = actual.copyFile;
  const stat = actual.stat;
  const lstat = actual.lstat;
  const mkdtemp = actual.mkdtemp;
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      const cleanup = attachmentCleanup;
      if (cleanup && String(args[0]) === cleanup.directory && !cleanup.fired) {
        cleanup.fired = true;
        const db = new NodeSqlite.DatabaseSync(cleanup.database);
        try {
          db.exec("DELETE FROM exodus_messages WHERE message_id = 'msg-be20'");
        } finally {
          db.close();
        }
        await actual.rm(NodePath.join(cleanup.directory, "note.txt"));
        await actual.rm(NodePath.join(cleanup.directory, "note.txt.txt"));
      }
      return actual.readdir(...args);
    },
    mkdtemp: async (
      prefix: Parameters<typeof mkdtemp>[0],
      options?: Parameters<typeof mkdtemp>[1],
    ) => {
      const text = String(prefix);
      if (recoveryDirectoryFault && text.includes("exodus-restore-recovery-")) {
        const stage = stagedRestoreRoots.at(-1);
        if (stage !== undefined) {
          try {
            const plain = await actual.readFile(
              NodePath.join(stage, "files", "userdata", "secrets", "token.bin"),
              "utf8",
            );
            recoveryDirectorySawPlaintext = plain === "secret-token";
          } catch {
            recoveryDirectorySawPlaintext = false;
          }
        }
        throw new Error("injected recovery directory failure");
      }
      const created = await mkdtemp(prefix, options);
      if (text.includes("exodus-restore-") && !text.includes("recovery")) {
        stagedRestoreRoots.push(created);
      }
      return created;
    },
    lstat: async (path: Parameters<typeof lstat>[0], options?: Parameters<typeof lstat>[1]) => {
      if (String(path) === unreadableIdentity) {
        throw Object.assign(new Error("injected advisory read failure"), { code: "EACCES" });
      }
      return lstat(path, options);
    },
    stat: async (path: Parameters<typeof stat>[0], options?: Parameters<typeof stat>[1]) => {
      const swap = archiveSwap;
      if (swap !== undefined && NodePath.resolve(String(path)) === swap.archivePath) {
        swap.seen += 1;
        if (swap.seen >= 2 && !swap.fired) {
          swap.fired = true;
          await actual.copyFile(swap.replacementPath, swap.archivePath);
        }
      }
      return stat(path, options);
    },
    rename: async (
      source: Parameters<typeof rename>[0],
      destination: Parameters<typeof rename>[1],
    ) => {
      const gate = renameGate;
      if (gate !== undefined && String(destination).startsWith(`${gate.destinationDir}/`)) {
        gate.entered();
        await gate.wait;
        gate.sawLock.push(isServerOwnershipHeld(gate.statePath));
      }
      const fault = installFault;
      if (fault !== undefined && destinationMatches(destination, fault)) {
        installFault = undefined;
        throw Object.assign(new Error("injected install failure"), { code: fault.code });
      }
      if (databaseReplaceEnoent(destination)) throw injectedEnoent();
      return rename(source, destination);
    },
    copyFile: async (
      source: Parameters<typeof copyFile>[0],
      destination: Parameters<typeof copyFile>[1],
      mode?: Parameters<typeof copyFile>[2],
    ) => {
      const rollback = rollbackFault;
      if (rollback !== undefined && destinationMatches(destination, rollback)) {
        throw new Error("injected rollback failure");
      }
      return copyFile(source, destination, mode);
    },
  };
});

const at = "2026-01-01T00:00:00.000Z";
const isBackupError = Schema.is(BackupError);

it.effect("restores trash bytes beside an active document with the same display name", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "trash-backup-" });
    const base = NodePath.join(root, "source");
    const restored = NodePath.join(root, "restored");
    yield* seedHome(base, NodePath.join(root, "missing"), NodePath.join(root, "project"));
    const relative = documentDirectory(BotId.make("bot-be20"));
    yield* fs.makeDirectory(NodePath.join(base, relative), { recursive: true });
    const trashName = "exodus-trash-ff0b5d6e-e3b8-45f3-8aae-33ab40fa5a01";
    yield* fs.writeFileString(NodePath.join(base, relative, trashName), "old draft");
    yield* fs.writeFileString(NodePath.join(base, relative, "draft.md"), "new draft");
    const digest = NodeCrypto.createHash("sha256").update("old draft").digest("hex");
    const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"));
    try {
      db.prepare(
        "INSERT INTO exodus_workbench_documents (document_id,owner_bot_id,title,updated_at,trash_token,trash_title,trash_identity) VALUES ('trash','bot-be20',?,?,'token','draft.md',?)",
      ).run(trashName, at, "sha256:" + digest);
      db.prepare(
        "INSERT INTO exodus_workbench_documents (document_id,owner_bot_id,title,updated_at) VALUES ('active','bot-be20','draft.md',?)",
      ).run(at);
    } finally {
      db.close();
    }
    const archivePath = NodePath.join(root, "trash.tar.gz");
    const options = { homeDir: root, buildMigrationHead: BUILD_MIGRATION_HEAD };
    yield* createBackup({ ...options, baseDir: base, outputPath: archivePath });
    yield* verifyBackup({ ...options, archivePath });
    yield* restoreBackup({ ...options, archivePath, baseDir: restored });
    assert.equal(
      yield* fs.readFileString(NodePath.join(restored, relative, trashName)),
      "old draft",
    );
    assert.equal(
      yield* fs.readFileString(NodePath.join(restored, relative, "draft.md")),
      "new draft",
    );
    const reopened = new NodeSqlite.DatabaseSync(
      NodePath.join(restored, "userdata", "statev2.sqlite"),
    );
    try {
      assert.equal(
        reopened
          .prepare(
            "SELECT trash_identity FROM exodus_workbench_documents WHERE document_id='trash'",
          )
          .get()?.trash_identity,
        "sha256:" + digest,
      );
    } finally {
      reopened.close();
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["direct", "alias"] as const)(
  "clears a restored worktree whose %s mapping resolves inside the destination home",
  (mode) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "worktree-home-remap-" });
      const base = NodePath.join(root, "source");
      const target = NodePath.join(root, "restored");
      const project = NodePath.join(root, "new-project");
      const old = NodePath.join(root, "old-project");
      const archivePath = NodePath.join(root, "backup.tar.gz");
      yield* fs.makeDirectory(project);
      yield* fs.makeDirectory(NodePath.join(target, "private"), { recursive: true });
      const alias = NodePath.join(root, "target-alias");
      yield* fs.symlink(NodePath.join(target, "private"), alias);
      yield* seedHome(base, old, NodePath.join(root, "unrelated-project"));
      const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata", "statev2.sqlite"));
      try {
        db.prepare("INSERT INTO exodus_threads (thread_id,payload_json) VALUES (?,?)").run(
          "tree",
          JSON.stringify({
            id: "tree",
            projectId: "project-missing",
            workspace: { kind: "project", projectId: "project-missing" },
            title: "tree",
            interactionMode: "default",
            createdAt: at,
            updatedAt: at,
            worktreePath: old + "/tree",
          }),
        );
      } finally {
        db.close();
      }
      const options = { homeDir: root, buildMigrationHead: BUILD_MIGRATION_HEAD };
      yield* createBackup({ ...options, baseDir: base, outputPath: archivePath });
      yield* restoreBackup({
        ...options,
        archivePath,
        baseDir: target,
        remap: [
          { from: old, to: project },
          { from: old + "/tree", to: mode === "alias" ? alias : NodePath.join(target, "private") },
        ],
      });
      const reopened = new NodeSqlite.DatabaseSync(
        NodePath.join(target, "userdata", "statev2.sqlite"),
        { readOnly: true },
      );
      try {
        const row = reopened
          .prepare(
            "SELECT json_extract(t.payload_json,'$.worktreePath') AS tree,p.workspace_root AS project FROM exodus_threads t JOIN exodus_projects p ON p.project_id=t.project_id WHERE t.thread_id='tree'",
          )
          .get();
        assert.equal(row?.tree, null);
        assert.equal(row?.tree ?? row?.project, project);
      } finally {
        reopened.close();
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "pins snapshot attachments before concurrent history cleanup and refuses an archive missing one",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "attachment-backup-cut-" });
      const baseDir = NodePath.join(homeDir, "source");
      const archivePath = NodePath.join(homeDir, "backup.tar.gz");
      const restored = NodePath.join(homeDir, "restored");
      const options = { homeDir, buildMigrationHead: BUILD_MIGRATION_HEAD };
      yield* seedHome(baseDir, NodePath.join(homeDir, "old"), NodePath.join(homeDir, "present"));
      const database = NodePath.join(baseDir, "userdata", "statev2.sqlite");
      const db = new NodeSqlite.DatabaseSync(database);
      try {
        db.prepare("UPDATE exodus_messages SET payload_json = ? WHERE message_id = 'msg-be20'").run(
          JSON.stringify({ text: "keep me", attachments: [{ id: "note" }] }),
        );
      } finally {
        db.close();
      }
      const directory = NodePath.join(baseDir, "userdata", "attachments");
      yield* fs.writeFileString(NodePath.join(directory, "note.txt.txt"), "retained sidecar");
      const cleanup = { directory, database, fired: false };
      attachmentCleanup = cleanup;
      try {
        yield* createBackup({ ...options, baseDir, outputPath: archivePath });
      } finally {
        attachmentCleanup = undefined;
      }
      assert.equal(cleanup.fired, true);
      assert.equal(yield* fs.exists(NodePath.join(directory, "note.txt")), false);
      yield* verifyBackup({ ...options, archivePath });
      yield* restoreBackup({ ...options, baseDir: restored, archivePath });
      assert.equal(
        yield* fs.readFileString(NodePath.join(restored, "userdata", "attachments", "note.txt")),
        "attachment-body",
      );
      assert.equal(
        yield* fs.readFileString(
          NodePath.join(restored, "userdata", "attachments", "note.txt.txt"),
        ),
        "retained sidecar",
      );
      const restoredDb = new NodeSqlite.DatabaseSync(
        NodePath.join(restored, "userdata", "statev2.sqlite"),
      );
      try {
        assert.ok(
          restoredDb.prepare("SELECT 1 FROM exodus_messages WHERE message_id = 'msg-be20'").get(),
        );
      } finally {
        restoredDb.close();
      }

      // Rebuild an internally checksummed archive whose DB still references the removed member.
      const unpacked = NodePath.join(homeDir, "unpacked");
      const members: Array<{ archivePath: string; sourcePath: string }> = [];
      yield* Effect.promise(() =>
        readArchive(archivePath, async (member) => {
          const destination = NodePath.join(unpacked, member.path);
          await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
          await readMember(member, destination);
          if (!member.path.startsWith("files/userdata/attachments/note."))
            members.push({ archivePath: member.path, sourcePath: destination });
        }),
      );
      const manifestPath = NodePath.join(unpacked, "manifest.json");
      const manifest = JSON.parse(yield* fs.readFileString(manifestPath));
      manifest.files = manifest.files.filter(
        (entry: { path: string }) => !entry.path.startsWith("files/userdata/attachments/note."),
      );
      yield* fs.writeFileString(manifestPath, JSON.stringify(manifest));
      const broken = NodePath.join(homeDir, "missing.tar.gz");
      yield* Effect.promise(() => writeArchive(broken, members, Date.parse(at)));
      assert.equal(
        (yield* verifyBackup({ ...options, archivePath: broken }).pipe(Effect.flip)).code,
        "ARCHIVE_INVALID",
      );
      const empty = NodePath.join(homeDir, "denied");
      assert.equal(
        (yield* restoreBackup({ ...options, baseDir: empty, archivePath: broken }).pipe(
          Effect.flip,
        )).code,
        "ARCHIVE_INVALID",
      );
      assert.equal(yield* fs.exists(NodePath.join(empty, "userdata", "statev2.sqlite")), false);
      yield* fs.remove(NodePath.join(restored, "userdata", "attachments", "note.txt"));
      const refusedOutput = NodePath.join(homeDir, "live-missing.tar.gz");
      assert.equal(
        (yield* createBackup({ ...options, baseDir: restored, outputPath: refusedOutput }).pipe(
          Effect.flip,
        )).code,
        "ARCHIVE_INVALID",
      );
      assert.equal(yield* fs.exists(refusedOutput), false);
    }).pipe(Effect.provide(NodeServices.layer)),
);

const seedHome = (baseDir: string, missingProject: string, presentProject: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO exodus_bots (
        bot_id, name, avatar, identity_color, lifecycle, deletion_barrier_at, is_main,
        default_provider_instance_id, default_model, default_effort, version, created_at, updated_at
      ) VALUES (
        'bot-be20', 'Ada', NULL, '#336699', 'active', NULL, 1,
        NULL, NULL, NULL, 1, ${at}, ${at}
      )
    `;
    yield* sql`
      INSERT INTO exodus_conversations (
        conversation_id, kind, bot_id, room_id, version, created_at, updated_at
      ) VALUES (
        'conv-be20', 'main', 'bot-be20', NULL, 1, ${at}, ${at}
      )
    `;
    yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, role, streaming, created_at, updated_at, payload_json, search_text
      ) VALUES (
        'msg-be20', 'thread-be20', 'user', 0, ${at}, ${at}, '{"text":"hello history"}', 'hello history'
      )
    `;
    yield* sql`
      INSERT INTO exodus_space_layout (scope_key, revision, document_json, updated_at)
      VALUES ('local', 1, '{"layout":{"root":"main"},"viewOverrides":{}}', ${at})
    `;
    yield* sql`
      INSERT INTO exodus_observation_subscriptions (
        subscription_id, source_kind, target_key, credential_scope_key, filter_digest,
        owner_kind, owner_id, status, version, created_at, updated_at
      ) VALUES (
        'sub-be20', 'schedule', 'daily', 'scope', 'digest',
        'user_private', 'user', 'active', 1, ${at}, ${at}
      )
    `;
    yield* sql`
      INSERT INTO exodus_observation_cursors (
        subscription_id, cursor_value, coverage_mode, last_sync_at, version
      ) VALUES (
        'sub-be20', 'cursor-7', 'full_catchup', ${at}, 1
      )
    `;
    yield* sql`
      INSERT INTO exodus_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES
        ('project-missing', 'Missing', ${missingProject}, '[]', ${at}, ${at}),
        ('project-present', 'Present', ${presentProject}, '[]', ${at}, ${at})
    `;
    yield* sql`INSERT INTO exodus_workbench_documents (document_id,owner_bot_id,title,project_id,project_root,updated_at)
      VALUES ('draft','ada','draft.md','project-missing',${missingProject},${at})`;
    const put = (relative: string, text: string) =>
      Effect.gen(function* () {
        const destination = path.join(baseDir, relative);
        yield* fs.makeDirectory(path.dirname(destination), { recursive: true });
        yield* fs.writeFileString(destination, text);
      });
    yield* put("userdata/persona/ada.md", "persona-body");
    yield* put("userdata/attachments/note.txt", "attachment-body");
    yield* put("userdata/avatars/ada.txt", "avatar-body");
    yield* put("userdata/themes/dawn.json", '{"id":"dawn"}');
    yield* put("userdata/settings.json", '{"name":"Ada"}');
    yield* put("userdata/keybindings.json", '{"bindings":[]}');
    yield* put("workflows/daily.json", '{"name":"daily"}');
    yield* put("userdata/secrets/token.bin", "secret-token");
    yield* put("pi/agent/auth.json", '{"token":"do-not-export"}');
    yield* put("pi/agent/sessions/one.json", '{"session":"kept-optionally"}');
    yield* put("pi/agent/models.json", '{"models":["local"]}');
    yield* put("userdata/server-runtime.json", '{"pid":1}');
  }).pipe(
    Effect.provide(
      Sqlite.layerFromPath(NodePath.join(baseDir, "userdata", "statev2.sqlite")).pipe(
        Layer.provide(layerSqliteMigrator),
        Layer.provide(ServerConfig.layerTest(baseDir, baseDir)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

const homeSnapshot = async (root: string) => {
  const lines: string[] = [];
  const visit = async (directory: string) => {
    let entries;
    try {
      entries = await NodeFSP.readdir(directory, { withFileTypes: true });
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return;
      throw cause;
    }
    for (const entry of entries) {
      const full = NodePath.join(directory, entry.name);
      const relative = NodePath.relative(root, full);
      if (
        relative === "userdata/server-owner.sqlite" ||
        relative.startsWith("userdata/server-owner.sqlite-")
      ) {
        continue;
      }
      if (entry.isDirectory()) {
        lines.push(`d ${relative}`);
        await visit(full);
        continue;
      }
      if (!entry.isFile()) {
        lines.push(`o ${relative}`);
        continue;
      }
      const hash = NodeCrypto.createHash("sha256")
        .update(await NodeFSP.readFile(full))
        .digest("hex");
      lines.push(`f ${relative} ${hash}`);
    }
  };
  await visit(root);
  lines.sort();
  return lines.join("\n");
};

const archivePaths = async (archivePath: string) => {
  const paths: string[] = [];
  await readArchive(archivePath, async (member) => {
    paths.push(member.path);
    for await (const _chunk of member.read()) {
      // Drain the entry so the next header can be read.
    }
  });
  return paths;
};

const readRestored = (databasePath: string) => {
  const db = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    const bot = db.prepare("SELECT name FROM exodus_bots WHERE bot_id = 'bot-be20'").get() as
      | { name: string }
      | undefined;
    const history = db
      .prepare("SELECT search_text FROM exodus_messages WHERE message_id = 'msg-be20'")
      .get() as { search_text: string } | undefined;
    const cursor = db
      .prepare(
        "SELECT cursor_value FROM exodus_observation_cursors WHERE subscription_id = 'sub-be20'",
      )
      .get() as { cursor_value: string } | undefined;
    const space = db
      .prepare("SELECT document_json FROM exodus_space_layout WHERE scope_key = 'local'")
      .get() as { document_json: string } | undefined;
    const projects = db
      .prepare("SELECT project_id, workspace_root FROM exodus_projects ORDER BY project_id")
      .all() as Array<{ project_id: string; workspace_root: string }>;
    return { bot, history, cursor, space, projects, integrity: integrityOk(databasePath) };
  } finally {
    db.close();
  }
};

const layoutRows = (base: string) => {
  const db = new NodeSqlite.DatabaseSync(NodePath.join(base, "userdata/statev2.sqlite"), {
    readOnly: true,
  });
  try {
    return db
      .prepare(
        "SELECT scope_key, revision, document_json, updated_at FROM exodus_space_layout ORDER BY scope_key",
      )
      .all();
  } finally {
    db.close();
  }
};

const spaceFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "be20-space-" });
  const source = NodePath.join(homeDir, "source");
  yield* seedHome(source, "/missing", "/present");
  const db = new NodeSqlite.DatabaseSync(NodePath.join(source, "userdata/statev2.sqlite"));
  try {
    // More recent foreign scope is not the exported layout.
    db.exec(
      `INSERT INTO exodus_space_layout VALUES ('foreign', 90, '{"unrelated":true}', '2027-01-01')`,
    );
  } finally {
    db.close();
  }
  const id = (base: string) => NodePath.join(base, "userdata", "environment-id");
  const backup = (name: string) =>
    createBackup({
      baseDir: source,
      homeDir,
      outputPath: NodePath.join(homeDir, name),
      buildMigrationHead: BUILD_MIGRATION_HEAD,
    });
  const restore = (baseDir: string, archivePath: string) =>
    restoreBackup({ baseDir, homeDir, archivePath, buildMigrationHead: BUILD_MIGRATION_HEAD });
  return { fs, homeDir, source, id, backup, restore };
});

it.effect("installs across devices without overwriting a linked read-only original", () =>
  Effect.gen(function* () {
    const { fs, homeDir, source, backup, restore } = yield* spaceFixture;
    const { archivePath } = yield* backup("cross-device.tar.gz");
    const dest = NodePath.join(homeDir, "dest");
    const relative = "userdata/persona/ada.md";
    const file = NodePath.join(dest, relative);
    const link = NodePath.join(homeDir, "original.md");
    yield* fs.makeDirectory(NodePath.dirname(file), { recursive: true });
    yield* fs.writeFileString(file, "original");
    yield* fs.chmod(file, 0o444);
    yield* fs.link(file, link);
    installFault = { destinationDir: dest, suffix: "/" + relative, code: "EXDEV" };
    yield* restore(dest, archivePath);
    assert.isUndefined(installFault);
    assert.equal(
      yield* fs.readFileString(file),
      yield* fs.readFileString(NodePath.join(source, relative)),
    );
    assert.equal(yield* fs.readFileString(link), "original");
  }).pipe(
    Effect.ensuring(Effect.sync(() => (installFault = undefined))),
    Effect.scoped,
    Effect.provide(NodeServices.layer),
  ),
);

it.effect("allows export after a rollback directory conflict before the first journal record", () =>
  Effect.gen(function* () {
    const { fs, source, backup, restore } = yield* spaceFixture;
    const { archivePath } = yield* backup("before.tar.gz");
    const runtime = NodePath.join(source, "runtime");
    yield* fs.writeFileString(runtime, "keep");
    const failure = yield* Effect.flip(restore(source, archivePath));
    assert.equal(failure.code, "RESTORE_FAILED");
    assert.equal(yield* fs.readFileString(runtime), "keep");
    yield* fs.remove(runtime);
    yield* backup("after.tar.gz");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "restores exactly the archived Host's Space row under the destination's own identity",
  () =>
    Effect.gen(function* () {
      const { fs, homeDir, source, id, backup, restore } = yield* spaceFixture;
      yield* fs.writeFileString(id(source), "local\n");
      const original = layoutRows(source);
      const { archivePath } = yield* backup("portable.tar.gz");
      assert.ok(
        !(yield* Effect.promise(() => archivePaths(archivePath))).some((p) =>
          p.includes("environment-id"),
        ),
      );
      for (const [name, existing] of [
        ["same", "local"],
        ["paired", "already-paired"],
        ["new", null],
      ] as const) {
        const dest = NodePath.join(homeDir, name);
        if (existing) {
          yield* fs.makeDirectory(NodePath.dirname(id(dest)), { recursive: true });
          yield* fs.writeFileString(id(dest), existing + "\n");
        }
        const receipt = yield* restore(dest, archivePath);
        assert.isUndefined(receipt.layoutNotice);
        const target = (yield* fs.readFileString(id(dest))).trim();
        if (existing) assert.equal(target, existing);
        else {
          assert.match(target, /^[a-f\d-]{36}$/);
          assert.notEqual(target, "local");
        }
        const rows = layoutRows(dest);
        assert.equal(rows.length, 2);
        for (const row of original) {
          const scope = row.scope_key;
          assert.ok(typeof scope === "string");
          const expected: (typeof original)[number] = {
            ...row,
            scope_key: scope === "local" ? target : scope,
          };
          assert.deepEqual({ ...rows.find((r) => r.scope_key === expected.scope_key) }, expected);
        }
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("preserves raw rows when the source or destination scope cannot be established", () =>
  Effect.gen(function* () {
    const { fs, homeDir, source, id, backup, restore } = yield* spaceFixture;
    const original = layoutRows(source);
    // Wrong dev Host ID must not become provenance for the backed-up userdata DB.
    yield* fs.makeDirectory(NodePath.join(source, "dev"));
    yield* fs.writeFileString(NodePath.join(source, "dev", "environment-id"), "foreign");
    for (const [name, value] of [
      ["legacy", ""],
      ["no-row", "absent"],
    ] as const) {
      if (value) yield* fs.writeFileString(id(source), value);
      const { archivePath } = yield* backup(name + ".tar.gz");
      const dest = NodePath.join(homeDir, name);
      const receipt = yield* restore(dest, archivePath);
      assert.equal(receipt.layoutNotice, "preserved-unmatched");
      assert.deepEqual(layoutRows(dest), original);
      assert.equal(yield* fs.exists(id(dest)), false);
    }
    yield* fs.writeFileString(id(source), "local");
    const { archivePath } = yield* backup("has-provenance.tar.gz");
    const recovering = NodePath.join(homeDir, "recovering");
    yield* fs.makeDirectory(NodePath.dirname(id(recovering)), { recursive: true });
    yield* fs.writeFileString(id(recovering) + ".recovery", "recovery-winner\n");
    const receipt = yield* restore(recovering, archivePath);
    assert.isUndefined(receipt.layoutNotice);
    assert.deepEqual(layoutRows(recovering), original);
    assert.equal(yield* fs.exists(id(recovering)), false);
    assert.equal(yield* fs.readFileString(id(recovering) + ".recovery"), "recovery-winner\n");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("legacy layout advisory is silent for a matched row, no rows, or uncertain target", () =>
  Effect.gen(function* () {
    const { fs, homeDir, source, id, backup, restore } = yield* spaceFixture;
    const original = layoutRows(source);
    const { archivePath } = yield* backup("legacy.tar.gz");
    for (const name of ["same", "different", "recovering", "unreadable"] as const) {
      const dest = NodePath.join(homeDir, name);
      yield* fs.makeDirectory(NodePath.dirname(id(dest)), { recursive: true });
      if (name === "recovering") yield* fs.writeFileString(id(dest) + ".recovery", "local");
      else yield* fs.writeFileString(id(dest), name === "same" ? "local" : "different");
      if (name === "unreadable") unreadableIdentity = id(dest);
      try {
        const receipt = yield* restore(dest, archivePath);
        assert.equal(
          receipt.layoutNotice,
          name === "different" ? "preserved-unmatched" : undefined,
        );
        assert.deepEqual(layoutRows(dest), original);
      } finally {
        unreadableIdentity = undefined;
      }
    }
    const db = new NodeSqlite.DatabaseSync(NodePath.join(source, "userdata/statev2.sqlite"));
    try {
      db.exec("DELETE FROM exodus_space_layout");
    } finally {
      db.close();
    }
    const empty = yield* backup("empty-layout.tar.gz");
    const dest = NodePath.join(homeDir, "empty");
    assert.isUndefined((yield* restore(dest, empty.archivePath)).layoutNotice);
    assert.deepEqual(layoutRows(dest), []);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "offline restore command reports the legacy layout limitation when known without treating read failures as restore failures",
  () =>
    Effect.gen(function* () {
      const { fs, homeDir, source, id, backup } = yield* spaceFixture;
      const workspace = NodePath.join(homeDir, "workspace");
      yield* fs.makeDirectory(workspace);
      const db = new NodeSqlite.DatabaseSync(NodePath.join(source, "userdata/statev2.sqlite"));
      try {
        db.prepare("UPDATE exodus_projects SET workspace_root = ?").run(workspace);
      } finally {
        db.close();
      }
      const archive = yield* backup("legacy-cli.tar.gz");
      const sourceRows = layoutRows(source);
      const runRestore = Command.runWith(makeBackupCommand(BUILD_MIGRATION_HEAD), {
        version: "0.0.0",
      });
      const layoutMessage = "Exodus may open with the default layout.";
      for (const unreadable of [false, true]) {
        const dest = NodePath.join(homeDir, unreadable ? "cli-unreadable" : "cli-destination");
        const from = (yield* TestConsole.logLines).length;
        const exitCodeBefore = process.exitCode;
        if (unreadable) unreadableIdentity = id(dest);
        try {
          yield* runRestore(["restore", "--base-dir", dest, "--archive", archive.archivePath]);
          // The handler returned success and left the process status untouched.
          assert.equal(process.exitCode, exitCodeBefore);
          assert.deepEqual(layoutRows(dest), sourceRows);
        } finally {
          unreadableIdentity = undefined;
        }
        const lines = (yield* TestConsole.logLines).slice(from).flat().map(String);
        const advisory = lines.findIndex((line) => line.includes(layoutMessage));
        const rollback = lines.findIndex((line) => line.startsWith("Rollback snapshot: "));
        const projects = lines.findIndex(
          (line) => line === "Every restored project path is present on this machine.",
        );
        assert.isAtLeast(rollback, 0);
        assert.isAbove(projects, rollback);
        if (unreadable) assert.equal(advisory, -1);
        else {
          assert.isAbove(advisory, rollback);
          assert.isAbove(projects, advisory);
        }
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.mergeAll(NodeServices.layer, NetService.layer, TestConsole.layer)),
    ),
);

it.effect(
  "refuses a destination-row collision and rolls back identity publication on a later install failure",
  () =>
    Effect.gen(function* () {
      const { fs, homeDir, source, id, backup, restore } = yield* spaceFixture;
      yield* fs.writeFileString(id(source), "local");
      const { archivePath } = yield* backup("rows.tar.gz");
      for (const collision of [true, false]) {
        const dest = NodePath.join(homeDir, collision ? "conflict" : "rollback");
        yield* fs.makeDirectory(NodePath.dirname(id(dest)), { recursive: true });
        if (collision) yield* fs.writeFileString(id(dest), "foreign\n");
        else installFault = { destinationDir: dest, suffix: "/userdata/persona/ada.md" };
        const before = yield* Effect.promise(() => homeSnapshot(dest));
        try {
          const failure = yield* Effect.flip(restore(dest, archivePath));
          assert.equal(failure.code, "RESTORE_FAILED");
          if (collision) assert.include(failure.detail, "different Space layout");
          assert.equal(yield* Effect.promise(() => homeSnapshot(dest)), before);
        } finally {
          installFault = undefined;
        }
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "backs up a live database, detects tampering, and restores without touching protected homes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-home-" });
      const baseDir = path.join(homeDir, "exodus");
      const restoredDir = path.join(homeDir, "restored");
      const presentProject = path.join(homeDir, "projects", "present");
      const missingProject = path.join(homeDir, "projects", "missing");
      const remappedProject = path.join(homeDir, "projects", "remapped");
      yield* fs.makeDirectory(presentProject, { recursive: true });
      yield* fs.makeDirectory(remappedProject, { recursive: true });
      yield* fs.makeDirectory(path.join(homeDir, ".t3"), { recursive: true });
      yield* fs.makeDirectory(path.join(homeDir, ".pi"), { recursive: true });
      yield* fs.writeFileString(path.join(homeDir, ".t3", "sentinel"), "t3-sentinel");
      yield* fs.writeFileString(path.join(homeDir, ".pi", "sentinel"), "pi-sentinel");
      yield* seedHome(baseDir, missingProject, presentProject);

      const writer = new NodeSqlite.DatabaseSync(path.join(baseDir, "userdata", "statev2.sqlite"));
      writer.exec("CREATE TABLE IF NOT EXISTS be20_live (id INTEGER PRIMARY KEY, note TEXT)");
      writer.exec("INSERT INTO be20_live (note) VALUES ('committed-before-snapshot')");
      // Hold a real, uncommitted SQLite write for the entire export. The independently
      // opened snapshot must contain the preceding commit, never this transaction.
      writer.exec(
        "BEGIN IMMEDIATE; INSERT INTO be20_live (note) VALUES ('uncommitted-during-snapshot')",
      );
      yield* TestClock.setTime(1_700_000_000_123);
      const archivePath = path.join(homeDir, "ada.exodus-backup.tar.gz");
      const created = yield* createBackup({
        baseDir,
        outputPath: archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        purpose: "export",
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            try {
              writer.exec("ROLLBACK");
            } finally {
              writer.close();
            }
          }),
        ),
      );
      assert.equal(created.manifest.credentialsIncluded, false);
      assert.equal(created.manifest.databaseMigrationHead, BUILD_MIGRATION_HEAD);

      const paths = yield* Effect.promise(() => archivePaths(archivePath));
      assert.ok(paths.includes("database/statev2.sqlite"));
      assert.ok(paths.includes("files/userdata/persona/ada.md"));
      assert.ok(paths.includes("files/userdata/settings.json"));
      assert.ok(paths.includes("files/workflows/daily.json"));
      assert.equal(
        paths.some((entry) => entry.includes("secrets/") || entry.endsWith("auth.json")),
        false,
      );
      assert.equal(
        paths.some((entry) => entry.includes("pi/agent/sessions")),
        false,
      );
      assert.equal(paths.includes("files/userdata/server-runtime.json"), false);

      const verified = yield* verifyBackup({
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
      });
      assert.equal(verified.valid, true);
      assert.equal(verified.manifest.createdAt, "2023-11-14T22:13:20.123Z");
      assert.equal(verified.manifest.createdAt, created.manifest.createdAt);

      const preview = (
        remap: NonNullable<Parameters<typeof verifyBackup>[0]["restorePreview"]>["remap"],
      ) =>
        verifyBackup({
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
          protectedBaseDir: baseDir,
          restorePreview: { remap },
        });
      const activeDb = path.join(baseDir, "userdata", "statev2.sqlite");
      const beforePreview = yield* fs.readFile(activeDb);
      const dbPreview = yield* preview([]);
      assert.deepEqual(
        dbPreview.restorePreview?.projects
          .map(({ originalPath, status }) => [originalPath, status])
          .sort(),
        [
          [missingProject, "missing"],
          [presentProject, "present"],
        ].sort(),
      );
      const remapped = yield* preview([{ from: missingProject, to: remappedProject }]);
      assert.deepEqual(
        remapped.restorePreview?.projects.find(
          ({ originalPath }) => originalPath === missingProject,
        ),
        {
          projectId: "project-missing",
          originalPath: missingProject,
          targetPath: remappedProject,
          status: "present",
        },
      );
      const colliding = yield* preview([{ from: missingProject, to: presentProject }]);
      assert.deepEqual(
        colliding.restorePreview?.projects.map(({ status }) => status),
        ["conflict", "conflict"],
      );
      if (symlinksSupported) {
        const alias = path.join(homeDir, "folder-alias");
        yield* fs.symlink(presentProject, alias);
        const absent = path.join(presentProject, "not-created");
        const aliased = yield* preview([
          { from: missingProject, to: absent },
          { from: presentProject, to: path.join(alias, "not-created") },
        ]);
        assert.equal(
          aliased.restorePreview?.projects.filter(({ status }) => status === "conflict").length,
          2,
        );
      }
      const unavailable = yield* preview([{ from: missingProject, to: archivePath }]);
      assert.equal(
        unavailable.restorePreview?.projects.find(
          ({ originalPath }) => originalPath === missingProject,
        )?.status,
        "unavailable",
      );
      const internal = yield* preview([{ from: missingProject, to: baseDir }]);
      assert.equal(
        internal.restorePreview?.projects.find(
          ({ originalPath }) => originalPath === missingProject,
        )?.status,
        "unavailable",
      );
      const rejected = yield* preview([
        { from: missingProject, to: path.join(homeDir, ".pi") },
      ]).pipe(Effect.flip);
      assert.equal(rejected.code, "PROTECTED_PATH");
      const liveDbRejected = yield* verifyBackup({
        archivePath: activeDb,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        protectedBaseDir: baseDir,
        restorePreview: { remap: [] },
      }).pipe(Effect.flip);
      assert.equal(liveDbRejected.code, "PROTECTED_PATH");
      assert.deepEqual(yield* fs.readFile(activeDb), beforePreview);
      assert.equal(yield* fs.exists(path.join(baseDir, "runtime", "restore-rollback")), false);

      const tampered = path.join(homeDir, "tampered.exodus-backup.tar.gz");
      const extracted = path.join(homeDir, "extracted");
      yield* Effect.promise(async () => {
        await readArchive(archivePath, async (member) => {
          const destination = NodePath.join(extracted, member.path);
          await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
          const handle = await NodeFSP.open(destination, "w");
          try {
            for await (const chunk of member.read()) await handle.write(chunk);
          } finally {
            await handle.close();
          }
        });
        const persona = NodePath.join(extracted, "files", "userdata", "persona", "ada.md");
        const body = await NodeFSP.readFile(persona);
        body[0] = body[0] === 0x70 ? 0x71 : 0x70;
        await NodeFSP.writeFile(persona, body);
        const members: Array<{ archivePath: string; sourcePath: string }> = [];
        const walk = async (directory: string, prefix: string) => {
          for (const name of await NodeFSP.readdir(directory)) {
            const full = NodePath.join(directory, name);
            const relative = prefix.length === 0 ? name : `${prefix}/${name}`;
            const info = await NodeFSP.stat(full);
            if (info.isDirectory()) await walk(full, relative);
            else members.push({ archivePath: relative, sourcePath: full });
          }
        };
        await walk(extracted, "");
        await writeArchive(tampered, members, 0);
      });
      const tamper = yield* Effect.flip(
        verifyBackup({ archivePath: tampered, homeDir, buildMigrationHead: BUILD_MIGRATION_HEAD }),
      );
      assert.equal(isBackupError(tamper), true);
      assert.equal(tamper.code, "CHECKSUM_MISMATCH");

      const protectedRestore = yield* Effect.flip(
        restoreBackup({
          baseDir: path.join(homeDir, ".t3"),
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
        }),
      );
      assert.equal(protectedRestore.code, "PROTECTED_PATH");

      const restored = yield* restoreBackup({
        baseDir: restoredDir,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        remap: [{ from: missingProject, to: remappedProject }],
      });
      assert.equal(restored.restored, true);
      assert.equal(
        restored.missingProjectPaths.some((project) => project.projectId === "project-missing"),
        false,
      );
      const databasePath = path.join(restoredDir, "userdata", "statev2.sqlite");
      const rows = readRestored(databasePath);
      assert.equal(rows.integrity, true);
      assert.equal(rows.bot?.name, "Ada");
      assert.equal(rows.history?.search_text, "hello history");
      assert.equal(rows.cursor?.cursor_value, "cursor-7");
      assert.ok(rows.space?.document_json.includes('"root":"main"'));
      assert.equal(
        rows.projects.find((project) => project.project_id === "project-missing")?.workspace_root,
        remappedProject,
      );
      assert.equal(
        rows.projects.find((project) => project.project_id === "project-present")?.workspace_root,
        presentProject,
      );
      const snapshot = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
      assert.equal(
        snapshot
          .prepare(
            "SELECT project_root FROM exodus_workbench_documents WHERE document_id = 'draft'",
          )
          .get()?.project_root,
        remappedProject,
      );
      const marker = snapshot
        .prepare("SELECT note FROM be20_live WHERE note = 'committed-before-snapshot'")
        .get();
      const uncommitted = snapshot
        .prepare("SELECT note FROM be20_live WHERE note = 'uncommitted-during-snapshot'")
        .get();
      snapshot.close();
      assert.ok(marker);
      assert.equal(uncommitted, undefined);
      assert.equal(
        yield* fs.readFileString(path.join(restoredDir, "userdata", "persona", "ada.md")),
        "persona-body",
      );
      assert.equal(
        yield* fs.readFileString(path.join(restoredDir, "userdata", "attachments", "note.txt")),
        "attachment-body",
      );
      assert.equal(
        yield* fs.readFileString(path.join(restoredDir, "workflows", "daily.json")),
        '{"name":"daily"}',
      );
      assert.equal(
        yield* fs.exists(path.join(restoredDir, "userdata", "secrets", "token.bin")),
        false,
      );
      assert.equal(yield* fs.exists(path.join(restoredDir, "pi", "agent", "auth.json")), false);
      assert.equal(
        yield* fs.exists(path.join(restoredDir, "userdata", "server-runtime.json")),
        false,
      );
      assert.equal(yield* fs.readFileString(path.join(homeDir, ".t3", "sentinel")), "t3-sentinel");
      assert.equal(yield* fs.readFileString(path.join(homeDir, ".pi", "sentinel")), "pi-sentinel");

      const opened = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const [bot] = yield* sql<{
          name: string;
        }>`SELECT name FROM exodus_bots WHERE bot_id = 'bot-be20'`;
        return bot?.name;
      }).pipe(
        Effect.provide(
          Sqlite.layerFromPath(databasePath).pipe(
            Layer.provide(layerSqliteMigrator),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
      assert.equal(opened, "Ada");
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "encrypts credential files and rejects the wrong passphrase before changing the destination",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-secret-home-" });
      const baseDir = path.join(homeDir, "exodus");
      const destination = path.join(homeDir, "restored");
      yield* fs.makeDirectory(path.join(baseDir, "userdata", "secrets"), { recursive: true });
      yield* fs.makeDirectory(path.join(baseDir, "pi", "agent"), { recursive: true });
      yield* fs.makeDirectory(path.join(homeDir, ".t3"), { recursive: true });
      yield* fs.writeFileString(
        path.join(baseDir, "userdata", "secrets", "token.bin"),
        "secret-token",
      );
      yield* fs.writeFileString(path.join(baseDir, "pi", "agent", "auth.json"), '{"token":"keep"}');
      yield* fs.writeFileString(path.join(homeDir, ".t3", "sentinel"), "untouched");
      const archivePath = path.join(homeDir, "secrets.exodus-backup.tar.gz");
      const created = yield* createBackup({
        baseDir,
        outputPath: archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        includeSecrets: true,
        encryptArchive: true,
        passphrase: "correct horse battery",
        purpose: "export",
      });
      assert.equal(created.manifest.credentialsIncluded, true);
      assert.equal(created.manifest.encrypted, true);
      assert.equal(
        Buffer.from(yield* fs.readFile(archivePath))
          .subarray(0, 8)
          .toString(),
        Buffer.from("EXODUS01").toString(),
      );
      const verified = yield* verifyBackup({
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "correct horse battery",
      });
      assert.equal(verified.manifest.encrypted, true);
      const wrong = yield* Effect.flip(
        verifyBackup({
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
          passphrase: "nope",
        }),
      );
      assert.equal(wrong.code, "PASSPHRASE_REJECTED");
      const refused = yield* Effect.flip(
        restoreBackup({
          baseDir: destination,
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
          passphrase: "nope",
        }),
      );
      assert.equal(refused.code, "PASSPHRASE_REJECTED");
      assert.equal(
        yield* fs.exists(path.join(destination, "userdata", "secrets", "token.bin")),
        false,
      );
      yield* restoreBackup({
        baseDir: destination,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "correct horse battery",
      });
      assert.equal(
        yield* fs.readFileString(path.join(destination, "userdata", "secrets", "token.bin")),
        "secret-token",
      );
      assert.equal(
        yield* fs.readFileString(path.join(destination, "pi", "agent", "auth.json")),
        '{"token":"keep"}',
      );
      assert.equal(yield* fs.readFileString(path.join(homeDir, ".t3", "sentinel")), "untouched");
      assert.equal(yield* fs.exists(path.join(destination, "documents")), false);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("refuses restore while the ownership lock is held and writes nothing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-lock-home-" });
    const baseDir = path.join(homeDir, "exodus");
    const destination = path.join(homeDir, "restored");
    yield* fs.makeDirectory(path.join(baseDir, "userdata", "persona"), { recursive: true });
    yield* fs.writeFileString(path.join(baseDir, "userdata", "persona", "ada.md"), "persona-body");
    const archivePath = path.join(homeDir, "lock.exodus-backup.tar.gz");
    yield* createBackup({
      baseDir,
      outputPath: archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      purpose: "export",
    });
    const statePath = path.join(destination, "userdata", "server-runtime.json");
    const personaPath = path.join(destination, "userdata", "persona", "ada.md");
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* holdServerOwnershipLock(statePath);
        const refused = yield* Effect.flip(
          restoreBackup({
            baseDir: destination,
            archivePath,
            homeDir,
            buildMigrationHead: BUILD_MIGRATION_HEAD,
          }),
        );
        assert.equal(refused.code, "SERVER_RUNNING");
        assert.equal(yield* fs.exists(personaPath), false);
      }),
    );
    yield* restoreBackup({
      baseDir: destination,
      archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
    });
    assert.equal(yield* fs.readFileString(personaPath), "persona-body");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("after cancel, does not continue a restore write without the ownership lock", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-cancel-home-" });
    const baseDir = path.join(homeDir, "exodus");
    const destination = path.join(homeDir, "restored");
    yield* fs.makeDirectory(path.join(baseDir, "userdata", "persona"), { recursive: true });
    yield* fs.writeFileString(path.join(baseDir, "userdata", "persona", "ada.md"), "persona-body");
    const archivePath = path.join(homeDir, "cancel.exodus-backup.tar.gz");
    yield* createBackup({
      baseDir,
      outputPath: archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      purpose: "export",
    });
    const statePath = path.join(destination, "userdata", "server-runtime.json");
    const personaPath = path.join(destination, "userdata", "persona", "ada.md");
    const entered = Promise.withResolvers<void>();
    const barrier = Promise.withResolvers<void>();
    const sawLock: boolean[] = [];
    renameGate = {
      destinationDir: destination,
      statePath,
      wait: barrier.promise,
      sawLock,
      entered: entered.resolve,
    };
    const fiber = yield* Effect.forkChild(
      restoreBackup({
        baseDir: destination,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
      }),
    );
    yield* Effect.promise(() => entered.promise);
    assert.equal(isServerOwnershipHeld(statePath), true);
    // interruptUnsafe returns once the cancel is requested, before the fiber exits.
    fiber.interruptUnsafe();
    yield* Effect.yieldNow;
    assert.equal(fiber.pollUnsafe(), undefined);
    assert.equal(isServerOwnershipHeld(statePath), true);
    barrier.resolve();
    yield* Fiber.await(fiber);
    assert.equal(isServerOwnershipHeld(statePath), false);
    assert.ok(sawLock.length > 0);
    assert.ok(sawLock.every((held) => held));
    assert.equal(yield* fs.readFileString(personaPath), "persona-body");
    assert.isDefined(fiber.pollUnsafe());
    assert.equal(yield* fs.readFileString(personaPath), "persona-body");
    assert.equal(isServerOwnershipHeld(statePath), false);
  }).pipe(
    Effect.ensuring(Effect.sync(() => (renameGate = undefined))),
    Effect.provide(NodeServices.layer),
  ),
);

it.effect(
  "a mid-write install error leaves the empty directory and the existing home unchanged",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-rollback-home-" });
      const baseDir = path.join(homeDir, "exodus");
      const presentProject = path.join(homeDir, "projects", "present");
      const missingProject = path.join(homeDir, "projects", "missing");
      yield* fs.makeDirectory(presentProject, { recursive: true });
      yield* seedHome(baseDir, missingProject, presentProject);
      const archivePath = path.join(homeDir, "ada.exodus-backup.tar.gz");
      yield* createBackup({
        baseDir,
        outputPath: archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        purpose: "export",
      });
      const sourceDatabase = path.join(baseDir, "userdata", "statev2.sqlite");

      const emptyDir = path.join(homeDir, "empty");
      yield* fs.makeDirectory(path.join(emptyDir, "userdata"), { recursive: true });
      const emptyBefore = yield* Effect.promise(() => homeSnapshot(emptyDir));
      installFault = { destinationDir: emptyDir, suffix: "/userdata/persona/ada.md" };
      const emptyFailure = yield* Effect.flip(
        restoreBackup({
          baseDir: emptyDir,
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
        }),
      );
      assert.equal(isBackupError(emptyFailure), true);
      assert.equal(emptyFailure.code, "RESTORE_FAILED");
      assert.equal(yield* Effect.promise(() => homeSnapshot(emptyDir)), emptyBefore);
      assert.equal(yield* fs.exists(path.join(emptyDir, "userdata", "statev2.sqlite")), false);
      assert.equal(yield* fs.exists(path.join(emptyDir, "runtime")), false);

      const existing = path.join(homeDir, "existing");
      const existingDatabase = path.join(existing, "userdata", "statev2.sqlite");
      yield* fs.makeDirectory(path.join(existing, "userdata", "persona"), { recursive: true });
      yield* fs.makeDirectory(path.join(existing, "workflows"), { recursive: true });
      yield* fs.writeFileString(
        path.join(existing, "userdata", "persona", "ada.md"),
        "old-persona",
      );
      yield* fs.writeFileString(path.join(existing, "userdata", "settings.json"), "old-settings");
      yield* fs.writeFileString(path.join(existing, "workflows", "daily.json"), "old-daily");
      yield* fs.writeFileString(path.join(existing, "userdata", "local-only.txt"), "local-only");
      yield* fs.writeFileString(
        path.join(existing, "userdata", "server-runtime.json"),
        "old-runtime",
      );
      yield* Effect.promise(async () => {
        await NodeFSP.copyFile(sourceDatabase, existingDatabase);
        const database = new NodeSqlite.DatabaseSync(existingDatabase);
        try {
          database.exec("UPDATE exodus_bots SET name = 'Old Ada' WHERE bot_id = 'bot-be20'");
        } finally {
          database.close();
        }
      });
      const existingBefore = yield* Effect.promise(() => homeSnapshot(existing));
      installFault = { destinationDir: existing, suffix: "/userdata/persona/ada.md" };
      const existingFailure = yield* Effect.flip(
        restoreBackup({
          baseDir: existing,
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
        }),
      );
      assert.equal(existingFailure.code, "RESTORE_FAILED");
      assert.equal(yield* Effect.promise(() => homeSnapshot(existing)), existingBefore);
      assert.equal(
        yield* fs.readFileString(path.join(existing, "userdata", "persona", "ada.md")),
        "old-persona",
      );
      assert.equal(
        yield* fs.readFileString(path.join(existing, "userdata", "local-only.txt")),
        "local-only",
      );
      assert.equal(readRestored(existingDatabase).bot?.name, "Old Ada");

      installFault = { destinationDir: existing, suffix: "/userdata/persona/ada.md" };
      rollbackFault = { destinationDir: existing, suffix: "/userdata/statev2.sqlite" };
      const rollbackFailure = yield* Effect.flip(
        restoreBackup({
          baseDir: existing,
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
        }),
      );
      assert.equal(rollbackFailure.code, "RESTORE_FAILED");
      assert.ok(rollbackFailure.detail.includes("injected install failure"));
      assert.ok(rollbackFailure.detail.includes("injected rollback failure"));
      assert.ok(rollbackFailure.detail.includes("Recovery materials remain at "));
      const recoveryPaths =
        rollbackFailure.detail
          .split("Recovery materials remain at ")[1]
          ?.replace(/\.$/, "")
          .split(" and ") ?? [];
      assert.equal(recoveryPaths.length, 2);
      assert.equal(yield* fs.exists(recoveryPaths[0] ?? ""), true);
      assert.equal(yield* fs.exists(recoveryPaths[1] ?? ""), true);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          installFault = undefined;
          rollbackFault = undefined;
          replaceEnoent = undefined;
        }),
      ),
      Effect.provide(NodeServices.layer),
    ),
);

it.effect(
  "a database replace ENOENT fails the restore and leaves the database sidecars unchanged",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-enoent-home-" });
      const baseDir = path.join(homeDir, "exodus");
      const presentProject = path.join(homeDir, "projects", "present");
      const missingProject = path.join(homeDir, "projects", "missing");
      yield* fs.makeDirectory(presentProject, { recursive: true });
      yield* seedHome(baseDir, missingProject, presentProject);
      const archivePath = path.join(homeDir, "ada.exodus-backup.tar.gz");
      yield* createBackup({
        baseDir,
        outputPath: archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        purpose: "export",
      });
      const destination = path.join(homeDir, "existing");
      const databasePath = path.join(destination, "userdata", "statev2.sqlite");
      const walPath = `${databasePath}-wal`;
      const shmPath = `${databasePath}-shm`;
      yield* fs.makeDirectory(path.join(destination, "userdata"), { recursive: true });
      yield* Effect.promise(async () => {
        await NodeFSP.copyFile(path.join(baseDir, "userdata", "statev2.sqlite"), databasePath);
        await NodeFSP.writeFile(walPath, "original-wal");
        await NodeFSP.writeFile(shmPath, "original-shm");
      });
      const digest = async (filePath: string) =>
        NodeCrypto.createHash("sha256")
          .update(await NodeFSP.readFile(filePath))
          .digest("hex");
      const before = yield* Effect.promise(async () => ({
        database: await digest(databasePath),
        wal: await digest(walPath),
        shm: await digest(shmPath),
      }));
      replaceEnoent = { destinationDir: destination };
      const failure = yield* Effect.flip(
        restoreBackup({
          baseDir: destination,
          archivePath,
          homeDir,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
        }),
      );
      assert.equal(isBackupError(failure), true);
      assert.equal(failure.code, "RESTORE_FAILED");
      const after = yield* Effect.promise(async () => ({
        database: await digest(databasePath),
        wal: await digest(walPath),
        shm: await digest(shmPath),
      }));
      assert.deepEqual(after, before);
      assert.equal(
        yield* fs.exists(path.join(destination, "userdata", "persona", "ada.md")),
        false,
      );
    }).pipe(
      Effect.ensuring(Effect.sync(() => (replaceEnoent = undefined))),
      Effect.provide(NodeServices.layer),
    ),
);

it.effect("a source backup replaced after verification is not installed", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-swap-home-" });
    const baseDir = path.join(homeDir, "exodus");
    const presentProject = path.join(homeDir, "projects", "present");
    const missingProject = path.join(homeDir, "projects", "missing");
    yield* fs.makeDirectory(presentProject, { recursive: true });
    yield* seedHome(baseDir, missingProject, presentProject);
    const archivePath = path.join(homeDir, "ada.exodus-backup.tar.gz");
    yield* createBackup({
      baseDir,
      outputPath: archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      purpose: "export",
    });
    const sourceDatabase = path.join(baseDir, "userdata", "statev2.sqlite");
    const originalDatabase = path.join(homeDir, "original.sqlite");
    yield* Effect.promise(() => NodeFSP.copyFile(sourceDatabase, originalDatabase));
    yield* Effect.promise(async () => {
      const database = new NodeSqlite.DatabaseSync(sourceDatabase);
      try {
        database.exec("UPDATE exodus_bots SET name = 'Replacement' WHERE bot_id = 'bot-be20'");
      } finally {
        database.close();
      }
    });
    const replacementPath = path.join(homeDir, "replacement.exodus-backup.tar.gz");
    yield* createBackup({
      baseDir,
      outputPath: replacementPath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      purpose: "export",
    });
    const destination = path.join(homeDir, "existing");
    const databasePath = path.join(destination, "userdata", "statev2.sqlite");
    const walPath = `${databasePath}-wal`;
    const shmPath = `${databasePath}-shm`;
    yield* fs.makeDirectory(path.join(destination, "userdata"), { recursive: true });
    yield* Effect.promise(async () => {
      await NodeFSP.copyFile(originalDatabase, databasePath);
      await NodeFSP.writeFile(walPath, "original-wal");
      await NodeFSP.writeFile(shmPath, "original-shm");
    });
    const digest = async (filePath: string) =>
      NodeCrypto.createHash("sha256")
        .update(await NodeFSP.readFile(filePath))
        .digest("hex");
    const before = yield* Effect.promise(async () => ({
      database: await digest(databasePath),
      wal: await digest(walPath),
      shm: await digest(shmPath),
    }));
    archiveSwap = {
      archivePath: NodePath.resolve(archivePath),
      replacementPath,
      seen: 0,
      fired: false,
    };
    const failure = yield* Effect.flip(
      restoreBackup({
        baseDir: destination,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
      }),
    );
    assert.equal(archiveSwap.fired, true);
    assert.equal(isBackupError(failure), true);
    assert.equal(failure.code, "ARCHIVE_INVALID");
    const after = yield* Effect.promise(async () => ({
      database: await digest(databasePath),
      wal: await digest(walPath),
      shm: await digest(shmPath),
    }));
    assert.deepEqual(after, before);
    const nameCheck = path.join(homeDir, "name-check.sqlite");
    yield* Effect.promise(() => NodeFSP.copyFile(databasePath, nameCheck));
    assert.equal(readRestored(nameCheck).bot?.name, "Ada");
    assert.equal(yield* fs.exists(path.join(destination, "userdata", "persona", "ada.md")), false);
  }).pipe(
    Effect.ensuring(Effect.sync(() => (archiveSwap = undefined))),
    Effect.provide(NodeServices.layer),
  ),
);

it.effect("a failed recovery directory removes the unpacked stage", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homeDir = yield* fs.makeTempDirectory({ prefix: "be20-stage-home-" });
    const baseDir = path.join(homeDir, "exodus");
    yield* fs.makeDirectory(path.join(baseDir, "userdata", "secrets"), { recursive: true });
    yield* fs.writeFileString(
      path.join(baseDir, "userdata", "secrets", "token.bin"),
      "secret-token",
    );
    const archivePath = path.join(homeDir, "secrets.exodus-backup.tar.gz");
    yield* createBackup({
      baseDir,
      outputPath: archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      includeSecrets: true,
      passphrase: "correct horse battery",
      purpose: "export",
    });
    const destination = path.join(homeDir, "existing");
    yield* fs.makeDirectory(path.join(destination, "userdata"), { recursive: true });
    const before = yield* Effect.promise(() => homeSnapshot(destination));
    stagedRestoreRoots.length = 0;
    recoveryDirectorySawPlaintext = false;
    recoveryDirectoryFault = true;
    const failure = yield* Effect.flip(
      restoreBackup({
        baseDir: destination,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "correct horse battery",
      }),
    );
    assert.equal(failure.code, "RESTORE_FAILED");
    assert.equal(recoveryDirectorySawPlaintext, true);
    assert.equal(stagedRestoreRoots.length, 1);
    assert.equal(yield* fs.exists(stagedRestoreRoots[0] ?? ""), false);
    assert.equal(yield* Effect.promise(() => homeSnapshot(destination)), before);
    assert.equal(
      yield* fs.exists(path.join(destination, "userdata", "secrets", "token.bin")),
      false,
    );

    recoveryDirectoryFault = false;
    yield* restoreBackup({
      baseDir: destination,
      archivePath,
      homeDir,
      buildMigrationHead: BUILD_MIGRATION_HEAD,
      passphrase: "correct horse battery",
    });
    assert.equal(stagedRestoreRoots.length, 2);
    assert.equal(yield* fs.exists(stagedRestoreRoots[1] ?? ""), false);
    assert.equal(
      yield* fs.readFileString(path.join(destination, "userdata", "secrets", "token.bin")),
      "secret-token",
    );

    const rolled = path.join(homeDir, "rolled");
    yield* fs.makeDirectory(path.join(rolled, "userdata"), { recursive: true });
    const rolledBefore = yield* Effect.promise(() => homeSnapshot(rolled));
    installFault = { destinationDir: rolled, suffix: "/userdata/secrets/token.bin" };
    const rolledFailure = yield* Effect.flip(
      restoreBackup({
        baseDir: rolled,
        archivePath,
        homeDir,
        buildMigrationHead: BUILD_MIGRATION_HEAD,
        passphrase: "correct horse battery",
      }),
    );
    assert.equal(rolledFailure.code, "RESTORE_FAILED");
    assert.equal(rolledFailure.detail.includes("Recovery materials remain"), false);
    assert.equal(stagedRestoreRoots.length, 3);
    assert.equal(yield* fs.exists(stagedRestoreRoots[2] ?? ""), false);
    assert.equal(yield* Effect.promise(() => homeSnapshot(rolled)), rolledBefore);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        recoveryDirectoryFault = false;
        recoveryDirectorySawPlaintext = false;
        stagedRestoreRoots.length = 0;
        installFault = undefined;
      }),
    ),
    Effect.provide(NodeServices.layer),
  ),
);

it.effect(
  "a pre-release archive with the same numeric migration head cannot replace a release profile",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-release-restore-" });
      const target = NodePath.join(homeDir, "target");
      yield* seedHome(target, "/missing", "/present");
      const archivePath = NodePath.join(homeDir, "preview.tar.gz");
      const source = NodePath.join(homeDir, "preview.sqlite");
      const database = new NodeSqlite.DatabaseSync(source);
      try {
        database.exec(
          "CREATE TABLE effect_sql_migrations(migration_id INTEGER PRIMARY KEY,name TEXT); INSERT INTO effect_sql_migrations VALUES (1,'EngineBaseline')",
        );
      } finally {
        database.close();
      }
      const bytes = yield* fs.readFile(source);
      const file = {
        path: "database/statev2.sqlite",
        bytes: bytes.length,
        sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
      };
      const manifest = NodePath.join(homeDir, "manifest.json");
      yield* fs.writeFileString(
        manifest,
        JSON.stringify({
          formatVersion: BACKUP_FORMAT_VERSION,
          createdAt: at,
          databaseMigration: {
            buildHead: 1,
            recordedHead: 1,
            recorded: [{ id: 1, name: "EngineBaseline" }],
          },
          source: { platform: "fixture", arch: "fixture", node: "fixture" },
          exclusions: [],
          credentials: { included: false },
          files: [file],
          projectPaths: [],
          spaceLayout: "database",
        }),
      );
      yield* Effect.promise(() =>
        writeArchive(
          archivePath,
          [
            { archivePath: file.path, sourcePath: source },
            { archivePath: "manifest.json", sourcePath: manifest },
          ],
          0,
        ),
      );
      const before = yield* Effect.promise(() => homeSnapshot(target));
      const archiveBefore = yield* fs.readFile(archivePath);
      const options = { archivePath, homeDir, buildMigrationHead: BUILD_MIGRATION_HEAD };
      assert.equal((yield* Effect.flip(verifyBackup(options))).code, "MIGRATION_INCOMPATIBLE");
      assert.equal(
        (yield* Effect.flip(restoreBackup({ ...options, baseDir: target }))).code,
        "MIGRATION_INCOMPATIBLE",
      );
      assert.equal(yield* Effect.promise(() => homeSnapshot(target)), before);
      assert.deepEqual(yield* fs.readFile(archivePath), archiveBefore);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "exports the local subject and history without transferable client trust even with credentials",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "subject-backup-" });
      const baseDir = NodePath.join(homeDir, "source");
      yield* seedHome(baseDir, "/missing", "/present");
      const dbPath = (dir: string) => NodePath.join(dir, "userdata", "statev2.sqlite");
      const signing = (dir: string) =>
        NodePath.join(dir, "userdata", "secrets", "server-signing-key.bin");
      yield* fs.writeFileString(signing(baseDir), "nonportable-signing-key");
      const owner = (db: NodeSqlite.DatabaseSync) =>
        db.prepare("SELECT subject_id FROM exodus_local_subject WHERE owner='user'").get()
          ?.subject_id;
      const source = new NodeSqlite.DatabaseSync(dbPath(baseDir));
      const subject = owner(source);
      assert.isString(subject);
      source.exec(`INSERT INTO auth_pairing_links(id,credential_digest,method,scopes,subject,created_at,expires_at) VALUES('pending','${pairingCredentialDigest("pending-private-code")}','one-time-token','[]','one-time-token','2026','2099');
 INSERT INTO auth_sessions(session_id,subject,scopes,method,issued_at,expires_at) VALUES('old-device-session','one-time-token','[]','bearer-access-token','2026','2099');
 INSERT INTO auth_connect_devices(proof_key_thumbprint,approved_at) VALUES('trusted-device-proof','2026');`);
      source.close();
      const inspect = (path: string) => {
        const db = new NodeSqlite.DatabaseSync(path, { readOnly: true });
        try {
          assert.equal(owner(db), subject);
          for (const table of ["auth_sessions", "auth_connect_devices", "auth_pairing_links"])
            assert.equal(db.prepare(`SELECT 1 FROM ${table}`).get(), undefined);
          assert.equal(
            db
              .prepare("SELECT bot_id FROM exodus_conversations WHERE conversation_id='conv-be20'")
              .get()?.bot_id,
            "bot-be20",
          );
        } finally {
          db.close();
        }
      };
      for (const includeSecrets of [false, true]) {
        const archivePath = NodePath.join(homeDir, `copy-${includeSecrets}.exodus-backup.tar.gz`);
        const destination = NodePath.join(homeDir, `restored-${includeSecrets}`);
        const options = {
          homeDir,
          archivePath,
          buildMigrationHead: BUILD_MIGRATION_HEAD,
          ...(includeSecrets ? { passphrase: "synthetic test passphrase" } : {}),
        };
        yield* createBackup({
          ...options,
          baseDir,
          outputPath: archivePath,
          purpose: "export",
          includeSecrets,
        });
        const archived = NodePath.join(homeDir, `archived-${includeSecrets}.sqlite`);
        yield* Effect.promise(() =>
          readArchive(archivePath, async (member) => {
            const bytes: Buffer[] = [];
            for await (const chunk of member.read()) bytes.push(Buffer.from(chunk));
            if (member.path === "credentials.enc") {
              const inner = NodePath.join(homeDir, "secrets.tar.gz");
              await NodeFSP.writeFile(
                inner,
                decryptCredentialPackage(Buffer.concat(bytes), "synthetic test passphrase"),
              );
              const paths = await archivePaths(inner);
              assert.include(paths, "userdata/secrets/token.bin");
              assert.notInclude(paths, "userdata/secrets/server-signing-key.bin");
            }
            if (member.path === "database/statev2.sqlite") {
              const body = Buffer.concat(bytes);
              assert.isFalse(body.includes("pending-private-code"));
              await NodeFSP.writeFile(archived, body);
            }
          }),
        );
        inspect(archived);
        yield* restoreBackup({ ...options, baseDir: destination });
        inspect(dbPath(destination));
        assert.isFalse(yield* fs.exists(signing(destination)));
        assert.equal(
          yield* fs.exists(NodePath.join(destination, "userdata", "secrets", "token.bin")),
          includeSecrets,
        );
      }
      const live = new NodeSqlite.DatabaseSync(dbPath(baseDir), { readOnly: true });
      try {
        assert.equal(
          live.prepare("SELECT credential_digest FROM auth_pairing_links").get()?.credential_digest,
          pairingCredentialDigest("pending-private-code"),
        );
      } finally {
        live.close();
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("keeps manual archives and refuses retention of replaced automatic files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped();
    const baseDir = NodePath.join(folder, "profile");
    yield* fs.makeDirectory(NodePath.join(baseDir, "userdata"), { recursive: true });
    const history = yield* makeBackupHistory(baseDir);
    const inspect = history.manage({ confirmed: true, action: "inspect" });
    yield* history.tick;
    assert.equal((yield* inspect).history.length, 0);
    yield* history.create({ confirmed: true, outputPath: NodePath.join(folder, "manual.tar.gz") });
    const manual = (yield* inspect).history[0]!;
    yield* Effect.flip(history.manage({ confirmed: true, action: "delete", id: manual.id }));
    yield* history.manage({
      confirmed: true,
      action: "schedule",
      schedule: { folder, days: 1, keep: 1 },
    });
    yield* history.tick;
    yield* history.tick;
    assert.equal((yield* inspect).history.length, 2);
    const auto = (yield* inspect).history[0]!;
    yield* TestClock.adjust("1 day");
    yield* history.tick;
    assert.equal(yield* fs.exists(auto.archivePath), false);
    assert.equal(yield* fs.exists(manual.archivePath), true);
    const latest = (yield* inspect).history[0]!;
    yield* fs.writeFileString(latest.archivePath, "replacement");
    yield* Effect.flip(history.manage({ confirmed: true, action: "delete", id: latest.id }));
    assert.equal(yield* fs.readFileString(latest.archivePath), "replacement");
  }).pipe(Effect.provide(layerSqliteMigrator.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect("defers encrypted import until shutdown and rejects a changed preview", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const homeDir = yield* fs.makeTempDirectoryScoped();
    const baseDir = NodePath.join(homeDir, "source");
    const destination = NodePath.join(homeDir, "destination");
    yield* seedHome(baseDir, NodePath.join(homeDir, "missing"), NodePath.join(homeDir, "project"));
    yield* fs.makeDirectory(destination);
    const archivePath = NodePath.join(homeDir, "transfer");
    const passphrase = "test only passphrase";
    const buildMigrationHead = BUILD_MIGRATION_HEAD;
    yield* createBackup({
      homeDir,
      baseDir,
      buildMigrationHead,
      outputPath: archivePath,
      encryptArchive: true,
      passphrase,
    });
    const preview = yield* verifyBackup({
      homeDir,
      archivePath,
      buildMigrationHead,
      passphrase,
      restorePreview: { remap: [] },
    });
    assert.equal(preview.manifest.credentialsIncluded, false);
    const offline = yield* makeOfflineRestore(destination);
    const input = {
      action: "restore",
      confirmed: true,
      digest: preview.digest!,
      request: { confirmed: true, archivePath, passphrase },
    } as const;
    yield* Effect.flip(offline.queue({ ...input, digest: "wrong" }, buildMigrationHead));
    yield* offline.queue(input, buildMigrationHead);
    assert.equal(yield* offline.last, null);
    const db = NodePath.join(destination, "userdata", "statev2.sqlite");
    assert.equal(yield* fs.exists(db), false);
    yield* offline.finish;
    assert.match((yield* offline.last) ?? "", /^Restored/);
    assert.equal(integrityOk(db), true);
    assert.equal(
      yield* fs.readFileString(NodePath.join(destination, "userdata", "persona", "ada.md")),
      "persona-body",
    );
    assert.equal(
      yield* fs.exists(NodePath.join(destination, "userdata", "secrets", "token.bin")),
      false,
    );
    yield* offline.queue(input, buildMigrationHead);
    yield* fs.writeFileString(archivePath, "changed");
    yield* offline.finish;
    assert.match((yield* offline.last) ?? "", /CHECKSUM_MISMATCH/);
  }).pipe(Effect.provide(layerDatabaseOwnershipLock.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect.each(["committed", "unfinished"] as const)(
  "refuses a backup missing a managed document (%s)",
  (archiveState) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-workbench-cut-" });
      const baseDir = NodePath.join(homeDir, "source");
      yield* seedHome(baseDir, "/missing", "/present");
      const outputPath = NodePath.join(homeDir, "workbench.tar.gz");
      const owner = BotId.make("bot-be20");
      const digest = NodeCrypto.createHash("sha256").update("present").digest("hex");
      const db = new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata/statev2.sqlite"));
      try {
        db.prepare(`INSERT INTO exodus_workbench_documents
        (document_id,owner_bot_id,title,updated_at) VALUES (?,?,?,?)`).run(
          "backup-document",
          owner,
          "notes.md",
          "2026-01-01T00:00:00.000Z",
        );
        db.prepare(
          "INSERT INTO exodus_workbench_versions(document_id,digest,contents,captured_at) VALUES(?,?,?,?)",
        ).run("backup-document", digest, "present", "2026-01-01T00:00:00.000Z");
      } finally {
        db.close();
      }
      const options = { baseDir, outputPath, homeDir, buildMigrationHead: BUILD_MIGRATION_HEAD };
      const absent = yield* Effect.flip(createBackup(options));
      assert.equal(absent.code, "ARCHIVE_INVALID");
      assert.equal(yield* fs.exists(outputPath), false);
      const dir = NodePath.join(baseDir, documentDirectory(owner));
      yield* fs.makeDirectory(dir, { recursive: true });
      yield* fs.writeFileString(NodePath.join(dir, "notes.md"), "present");
      yield* createBackup(options);
      assert.isTrue((yield* verifyBackup({ ...options, archivePath: outputPath })).valid);
      const destination = NodePath.join(homeDir, "destination");
      yield* restoreBackup({ ...options, baseDir: destination, archivePath: outputPath });
      const damaged = NodePath.join(destination, documentDirectory(owner), "notes.md");
      yield* fs.remove(damaged);
      const dbPath = NodePath.join(destination, "userdata/statev2.sqlite");
      const liveBefore = yield* fs.readFile(dbPath);
      const failed = yield* Effect.flip(
        restoreBackup({
          ...options,
          baseDir: destination,
          archivePath: outputPath,
        }),
      );
      assert.equal(failed.code, "RESTORE_FAILED");
      assert.match(failed.detail, /destination could not be backed up/);
      assert.deepEqual(yield* fs.readFile(dbPath), liveBefore);
      assert.isFalse(yield* fs.exists(damaged));

      // Model an older writer that included the database but never listed the missing ordinary file.
      const archivePath = NodePath.join(homeDir, "old-with-history-only.tar.gz");
      yield* Effect.promise(async () => {
        const scratch = await NodeFSP.mkdtemp(NodePath.join(homeDir, "old-"));
        const members: Array<{ archivePath: string; sourcePath: string }> = [];
        const omitted = "files/" + documentDirectory(owner) + "/notes.md";
        await readArchive(outputPath, async (member) => {
          if (member.path === omitted) {
            await readMember(member, undefined);
            return;
          }
          const target = NodePath.join(scratch, member.path);
          await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
          await readMember(member, target);
          members.push({ archivePath: member.path, sourcePath: target });
        });
        const manifestPath = NodePath.join(scratch, "manifest.json");
        const manifest = JSON.parse(await NodeFSP.readFile(manifestPath, "utf8"));
        manifest.files = manifest.files.filter((entry: { path: string }) => entry.path !== omitted);
        if (archiveState === "unfinished") {
          const member = "database/statev2.sqlite";
          const filename = NodePath.join(scratch, member);
          const interrupted = new NodeSqlite.DatabaseSync(filename);
          try {
            interrupted
              .prepare("UPDATE exodus_workbench_documents SET pending_digest = ?")
              .run(digest);
          } finally {
            interrupted.close();
          }
          const bytes = await NodeFSP.readFile(filename);
          manifest.files = manifest.files.map((entry: { path: string }) =>
            entry.path === member
              ? {
                  path: member,
                  bytes: bytes.length,
                  sha256: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
                }
              : entry,
          );
        }
        await NodeFSP.writeFile(manifestPath, JSON.stringify(manifest));
        await writeArchive(archivePath, members, 0);
      });
      assert.equal(
        (yield* Effect.flip(verifyBackup({ ...options, archivePath }))).code,
        "ARCHIVE_INVALID",
      );
      const rejectedRestore = yield* restoreBackup({
        ...options,
        archivePath,
        baseDir: destination,
      }).pipe(Effect.flip);
      assert.equal(rejectedRestore.code, "ARCHIVE_INVALID");
      const history = yield* salvageBackupDocument({
        ...options,
        archivePath,
        revision: { documentId: "backup-document", digest },
      });
      assert.equal(history.contents, "present");
      assert.deepEqual(yield* fs.readFile(dbPath), liveBefore);
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
