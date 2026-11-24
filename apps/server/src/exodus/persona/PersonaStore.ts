import { TrimmedNonEmptyString } from "@t3tools/contracts";
import {
  Revision,
  type BotId,
  type PersonaDocumentKind,
  type PersonaOwner,
  type PersonaTriggerSource,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const ownerIdOf = (owner: PersonaOwner): string => (owner.kind === "bot" ? owner.botId : "");

export const VersionRow = Schema.Struct({
  ownerKind: Schema.Literals(["product", "user", "bot"]),
  ownerId: Schema.String,
  documentKind: Schema.Literals(["public_baseline", "about_me", "self_agreement", "self_habits"]),
  revision: Revision,
  digest: TrimmedNonEmptyString,
  byteLength: Schema.Number,
  charLength: Schema.Number,
  relativePath: Schema.String,
  createdAt: Schema.String,
  triggerSource: Schema.Literals([
    "seed",
    "user_edit",
    "bot_self_agreement",
    "bot_self_habits",
    "user_revert",
    "user_reset",
    "product_release",
  ]),
  sourceRef: Schema.NullOr(Schema.String),
  previousRevision: Schema.NullOr(Revision),
});
export type VersionRow = typeof VersionRow.Type;

const decodeVersion = Schema.decodeUnknownEffect(VersionRow);

export const readPointer = Effect.fn("PersonaStore.readPointer")(function* (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    readonly currentRevision: number | null;
    readonly updatedAt: string;
  }>`
    SELECT current_revision AS currentRevision, updated_at AS updatedAt
    FROM exodus_persona_pointers
    WHERE owner_kind = ${owner.kind} AND owner_id = ${ownerIdOf(owner)}
      AND document_kind = ${documentKind}
  `;
  return row === undefined
    ? undefined
    : {
        currentRevision: row.currentRevision === null ? null : Revision.make(row.currentRevision),
        updatedAt: row.updatedAt,
      };
});

export const readVersion = Effect.fn("PersonaStore.readVersion")(function* (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
  revision: Revision,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT owner_kind AS ownerKind, owner_id AS ownerId, document_kind AS documentKind,
           revision, digest, byte_length AS byteLength, char_length AS charLength,
           relative_path AS relativePath, created_at AS createdAt,
           trigger_source AS triggerSource, source_ref AS sourceRef,
           previous_revision AS previousRevision
    FROM exodus_persona_versions
    WHERE owner_kind = ${owner.kind} AND owner_id = ${ownerIdOf(owner)}
      AND document_kind = ${documentKind} AND revision = ${revision}
  `;
  return row === undefined ? undefined : yield* decodeVersion(row).pipe(Effect.orDie);
});

export const listHistory = Effect.fn("PersonaStore.listHistory")(function* (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT owner_kind AS ownerKind, owner_id AS ownerId, document_kind AS documentKind,
           revision, digest, byte_length AS byteLength, char_length AS charLength,
           relative_path AS relativePath, created_at AS createdAt,
           trigger_source AS triggerSource, source_ref AS sourceRef,
           previous_revision AS previousRevision
    FROM exodus_persona_versions
    WHERE owner_kind = ${owner.kind} AND owner_id = ${ownerIdOf(owner)}
      AND document_kind = ${documentKind}
    ORDER BY revision DESC
  `;
  return yield* Effect.forEach(rows, (row) => decodeVersion(row).pipe(Effect.orDie));
});

export const listRelativePaths = Effect.fn("PersonaStore.listRelativePaths")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly relativePath: string }>`
    SELECT DISTINCT relative_path AS relativePath FROM exodus_persona_versions
  `;
  return rows.map((row) => row.relativePath);
});

export interface VersionInsert {
  readonly owner: PersonaOwner;
  readonly documentKind: PersonaDocumentKind;
  readonly revision: Revision;
  readonly digest: string;
  readonly byteLength: number;
  readonly charLength: number;
  readonly relativePath: string;
  readonly createdAt: string;
  readonly triggerSource: PersonaTriggerSource;
  readonly sourceRef: SourceId | null;
  readonly previousRevision: Revision | null;
}

export const insertVersion = Effect.fn("PersonaStore.insertVersion")(function* (
  input: VersionInsert,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    INSERT INTO exodus_persona_versions (
      owner_kind, owner_id, document_kind, revision, digest, byte_length, char_length,
      relative_path, created_at, trigger_source, source_ref, previous_revision
    ) VALUES (
      ${input.owner.kind}, ${ownerIdOf(input.owner)}, ${input.documentKind}, ${input.revision},
      ${input.digest}, ${input.byteLength}, ${input.charLength}, ${input.relativePath},
      ${input.createdAt}, ${input.triggerSource}, ${input.sourceRef}, ${input.previousRevision}
    )
    ON CONFLICT DO NOTHING
    RETURNING revision
  `;
  return rows.length === 1;
});

export const hasVersions = Effect.fn("PersonaStore.hasVersions")(function* (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT 1 FROM exodus_persona_versions
    WHERE owner_kind = ${owner.kind} AND owner_id = ${ownerIdOf(owner)}
      AND document_kind = ${documentKind}
    LIMIT 1
  `;
  return row !== undefined;
});

export const casPointer = Effect.fn("PersonaStore.casPointer")(function* (input: {
  readonly owner: PersonaOwner;
  readonly documentKind: PersonaDocumentKind;
  readonly expectedRevision: Revision | null;
  readonly nextRevision: Revision;
  readonly updatedAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const ownerId = ownerIdOf(input.owner);
  if (input.expectedRevision === null) {
    const rows = yield* sql`
      INSERT INTO exodus_persona_pointers (
        owner_kind, owner_id, document_kind, current_revision, updated_at
      ) VALUES (${input.owner.kind}, ${ownerId}, ${input.documentKind}, ${input.nextRevision}, ${input.updatedAt})
      ON CONFLICT(owner_kind, owner_id, document_kind) DO UPDATE
      SET current_revision = excluded.current_revision, updated_at = excluded.updated_at
      WHERE exodus_persona_pointers.current_revision IS NULL
      RETURNING current_revision
    `;
    return rows.length === 1;
  }
  const rows = yield* sql`
    UPDATE exodus_persona_pointers
    SET current_revision = ${input.nextRevision}, updated_at = ${input.updatedAt}
    WHERE owner_kind = ${input.owner.kind} AND owner_id = ${ownerId}
      AND document_kind = ${input.documentKind}
      AND current_revision = ${input.expectedRevision}
    RETURNING current_revision
  `;
  return rows.length === 1;
});

export const listBotRevisions = Effect.fn("PersonaStore.listBotRevisions")(function* (
  botId: BotId,
  documentKind: "self_agreement" | "self_habits",
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly revision: number }>`
    SELECT revision FROM exodus_persona_versions
    WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
  `;
  return rows.map((row) => Revision.make(row.revision));
});

export const snapshotPersonaRefs = Effect.fn("PersonaStore.snapshotPersonaRefs")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{
    readonly agreement: number | null;
    readonly habits: number | null;
  }>`
    SELECT json_extract(snapshot_json, '$.personaVersionRefs.selfAgreementVersion') AS agreement,
           json_extract(snapshot_json, '$.personaVersionRefs.selfHabitsVersion') AS habits
    FROM exodus_execution_snapshots AS snapshot
    JOIN exodus_execution_bindings AS binding
      ON binding.binding_id = snapshot.binding_id
    WHERE binding.bot_id = ${botId}
  `;
});
