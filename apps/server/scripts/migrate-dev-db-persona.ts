import { PersonaIntegrityError, type PersonaOwner } from "@exodus/contracts/bot";
import { BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { copyVerifiedPersonaBlob } from "../src/bot/persona/storage/PersonaBlobs.ts";
import {
  blobRelativePath,
  personaRootFromStateDir,
} from "../src/bot/persona/storage/PersonaFiles.ts";
import { VersionRow } from "../src/bot/persona/storage/PersonaStore.ts";

const { ownerKind, ownerId, documentKind, revision, digest, relativePath } = VersionRow.fields;
const decodeBlobs = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ownerKind, ownerId, documentKind, revision, digest, relativePath })),
);

export const copySnapshotPersonaBlobs = Effect.fn("migrateDevDb.copyPersonaBlobs")(function* (
  sourceStateDir: string,
  targetStateDir: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const path = yield* Path.Path;
  const tables = yield* sql`
    SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'exodus_persona_versions'
  `;
  if (tables.length === 0) return;

  const rows = yield* sql`
    SELECT owner_kind AS ownerKind, owner_id AS ownerId, document_kind AS documentKind,
           revision, digest, relative_path AS relativePath
    FROM exodus_persona_versions
    ORDER BY owner_kind, owner_id, document_kind, revision
  `;
  const source = { path, root: personaRootFromStateDir(path, sourceStateDir) };
  const target = { path, root: personaRootFromStateDir(path, targetStateDir) };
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
    yield* copyVerifiedPersonaBlob(source, target, blob);
  }
});
