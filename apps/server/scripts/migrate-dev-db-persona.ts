import { PersonaIntegrityError, type PersonaOwner } from "@exodus/contracts/bot";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  copyVerifiedPersonaBlob,
  hasVerifiedPersonaBlob,
  linkStagedPersonaBlob,
  unlinkUnreferencedStagedPersonaBlob,
  verifyPersonaBlob,
  type PersonaBlobIdentity,
} from "../src/bot/persona/storage/PersonaBlobs.ts";
import {
  blobRelativePath,
  personaRootFromStateDir,
} from "../src/bot/persona/storage/PersonaFiles.ts";
import { VersionRow } from "../src/bot/persona/storage/PersonaStore.ts";

const { ownerKind, ownerId, documentKind, revision, digest, relativePath } = VersionRow.fields;
const decodeBlobs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ownerKind, ownerId, documentKind, revision, digest, relativePath })),
);

const hasPersonaVersionTable = Effect.fn("migrateDevDb.hasPersonaVersionTable")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_persona_versions'
  `;
  return tables.length > 0;
});

const readSnapshotPersonaBlobs = Effect.fn("migrateDevDb.readPersonaBlobs")(function* () {
  if (!(yield* hasPersonaVersionTable())) return [];
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT owner_kind AS ownerKind, owner_id AS ownerId, document_kind AS documentKind,
           revision, digest, relative_path AS relativePath
    FROM exodus_persona_versions
    ORDER BY owner_kind, owner_id, document_kind, revision
  `;
  const blobs = new Map<string, PersonaBlobIdentity>();
  for (const blob of yield* decodeBlobs(rows)) {
    const owner: PersonaOwner =
      blob.ownerKind === "bot"
        ? { kind: "bot", botId: BotId.make(blob.ownerId) }
        : { kind: blob.ownerKind };
    if (blob.relativePath !== blobRelativePath(owner, blob.documentKind, blob.digest)) {
      return yield* new PersonaIntegrityError({
        anomaly: "escaped",
        documentKind: blob.documentKind,
        revision: blob.revision,
      });
    }
    blobs.set(blob.relativePath, blob);
  }
  return [...blobs.values()];
});

export const copySnapshotPersonaBlobs = Effect.fn("migrateDevDb.copyPersonaBlobs")(function* (
  sourceStateDir: string,
  targetStateDir: string,
) {
  const path = yield* Path.Path;
  const source = { path, root: personaRootFromStateDir(path, sourceStateDir) };
  const target = { path, root: personaRootFromStateDir(path, targetStateDir) };
  for (const blob of yield* readSnapshotPersonaBlobs()) {
    yield* copyVerifiedPersonaBlob(source, target, blob);
  }
});

const readInstalledReferences = Effect.fn("migrateDevDb.readInstalledReferences")(function* (
  databasePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const paths = new Set<string>();
  if (!(yield* fs.exists(databasePath))) return paths;
  yield* Effect.gen(function* () {
    if (!(yield* hasPersonaVersionTable())) return;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly relativePath: string }>`
      SELECT DISTINCT relative_path AS relativePath FROM exodus_persona_versions
    `;
    for (const row of rows) paths.add(row.relativePath);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath, readonly: true })));
  return paths;
});

export const preflightSnapshotPersonaBlobs = Effect.fn("migrateDevDb.preflightPersonaBlobs")(
  function* (stagingDir: string, databasePath: string) {
    const path = yield* Path.Path;
    const staged = { path, root: personaRootFromStateDir(path, stagingDir) };
    const target = { path, root: personaRootFromStateDir(path, path.dirname(databasePath)) };
    const blobs = yield* readSnapshotPersonaBlobs();
    for (const blob of blobs) {
      yield* verifyPersonaBlob(staged, blob);
      yield* hasVerifiedPersonaBlob(target, blob);
    }

    // The caller holds the server ownership lock through installation and rollback.
    return <A, E, R>(install: Effect.Effect<A, E, R>) => {
      const linked: Array<{
        readonly blob: PersonaBlobIdentity;
        readonly inode: { readonly dev: bigint; readonly ino: bigint };
      }> = [];
      const rollback = Effect.gen(function* () {
        const referenced = yield* readInstalledReferences(databasePath);
        for (const { blob, inode } of linked) {
          if (referenced.has(blob.relativePath)) continue;
          yield* unlinkUnreferencedStagedPersonaBlob(target, blob, inode).pipe(
            Effect.catch((cause) => Effect.logError("Could not roll back a persona blob", cause)),
          );
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logError("Could not verify installed persona references for rollback", cause),
        ),
      );
      return Effect.gen(function* () {
        for (const blob of blobs) {
          if (yield* hasVerifiedPersonaBlob(target, blob)) continue;
          const inode = yield* linkStagedPersonaBlob(staged, target, blob);
          if (inode !== undefined) linked.push({ blob, inode });
          yield* verifyPersonaBlob(target, blob);
        }
        return yield* install;
      }).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) && linked.length > 0 ? rollback : Effect.void,
        ),
        Effect.uninterruptible,
      );
    };
  },
);
