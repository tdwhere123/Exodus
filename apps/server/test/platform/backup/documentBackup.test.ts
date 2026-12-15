// @effect-diagnostics nodeBuiltinImport:off -- exercise native directory links on the backup boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { BUILD_MIGRATION_HEAD } from "../../../src/composition/startup/migrations/Migrations.ts";
import { layerDatabaseOwnershipLock } from "../../../src/host/connection/service/serverOwnership.ts";
import { createBackup, restoreBackup } from "../../../src/platform/sqlite/backup/BackupRestore.ts";

it.effect("restores personal and shared documents without following external folders", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "document-backup-" });
    const baseDir = NodePath.join(homeDir, "exodus");
    const documents = NodePath.join(baseDir, "documents");
    const external = NodePath.join(homeDir, "other-project");
    const archivePath = NodePath.join(homeDir, "documents.tar.gz");
    const restored = NodePath.join(homeDir, "restored");
    const options = { homeDir, buildMigrationHead: BUILD_MIGRATION_HEAD };
    yield* fs.makeDirectory(external);
    yield* fs.writeFileString(NodePath.join(external, "outside.txt"), "outside");
    yield* fs.makeDirectory(NodePath.join(documents, "bot-a"), { recursive: true });
    yield* fs.makeDirectory(NodePath.join(documents, "shared", "notes"), { recursive: true });
    yield* fs.writeFileString(NodePath.join(documents, "bot-a", "draft.md"), "personal");
    yield* fs.writeFileString(NodePath.join(documents, "shared", "notes", "draft.md"), "shared");
    yield* Effect.promise(() =>
      NodeFSP.symlink(external, NodePath.join(documents, "external"), "junction"),
    );
    const created = yield* createBackup({ ...options, baseDir, outputPath: archivePath });
    assert.equal(created.manifest.fileCount, 2);
    assert.ok(
      created.manifest.exclusions.some(
        (entry) => entry.pattern === "documents/external" && entry.reason === "symlink",
      ),
    );
    yield* restoreBackup({ ...options, baseDir: restored, archivePath }).pipe(
      Effect.provide(layerDatabaseOwnershipLock),
    );
    assert.equal(
      yield* fs.readFileString(NodePath.join(restored, "documents", "bot-a", "draft.md")),
      "personal",
    );
    assert.equal(
      yield* fs.readFileString(NodePath.join(restored, "documents", "shared", "notes", "draft.md")),
      "shared",
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rejects a linked or unreadable documents root instead of writing a partial backup", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "document-backup-" });
    const baseDir = NodePath.join(homeDir, "exodus");
    const documents = NodePath.join(baseDir, "documents");
    const external = NodePath.join(homeDir, "other-project");
    const outputPath = NodePath.join(homeDir, "documents.tar.gz");
    const options = { baseDir, homeDir, outputPath, buildMigrationHead: BUILD_MIGRATION_HEAD };
    yield* fs.makeDirectory(baseDir);
    yield* fs.makeDirectory(external);
    yield* fs.writeFileString(NodePath.join(external, "outside.txt"), "outside");
    yield* Effect.promise(() => NodeFSP.symlink(external, documents, "junction"));
    assert.equal((yield* Effect.flip(createBackup(options))).code, "PROTECTED_PATH");
    assert.equal(yield* fs.exists(outputPath), false);
    yield* Effect.promise(() => NodeFSP.unlink(documents));
    yield* fs.writeFileString(documents, "not a directory");
    assert.equal((yield* Effect.flip(createBackup(options))).code, "RESTORE_FAILED");
    assert.equal(yield* fs.exists(outputPath), false);
  }).pipe(Effect.provide(NodeServices.layer)),
);
