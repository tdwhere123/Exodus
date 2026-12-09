import { IsoDateTime, Revision, SourceId, type BotId } from "@exodus/contracts/protocol/identity";
import {
  PersonaDocumentKind,
  PersonaTriggerSource,
  PersonaIntegrityError,
  type PersonaOwner,
} from "@exodus/contracts/bot";
import { PersonaVersionRefs } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { blobRelativePath } from "./PersonaFiles.ts";

const ownerIdOf = (owner: PersonaOwner): string => (owner.kind === "bot" ? owner.botId : "");

export const VersionRow = Schema.Struct({
  ownerKind: Schema.Literals(["product", "user", "bot"]),
  ownerId: Schema.String,
  documentKind: PersonaDocumentKind,
  revision: Revision,
  digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  byteLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  charLength: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  relativePath: Schema.String,
  createdAt: IsoDateTime,
  triggerSource: PersonaTriggerSource,
  sourceRef: Schema.NullOr(SourceId),
  previousRevision: Schema.NullOr(Revision),
});
export type VersionRow = typeof VersionRow.Type;

const decodeVersion = Schema.decodeUnknownEffect(VersionRow);

const corrupt = (documentKind: PersonaDocumentKind, revision: Revision | null = null) =>
  new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision });

const persistedVersion = Effect.fn("PersonaStore.decodeVersion")(function* (
  row: unknown,
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
) {
  const version = yield* decodeVersion(row).pipe(Effect.mapError(() => corrupt(documentKind)));
  if (version.relativePath !== blobRelativePath(owner, documentKind, version.digest)) {
    return yield* new PersonaIntegrityError({
      anomaly: "escaped",
      documentKind,
      revision: version.revision,
    });
  }
  return version;
});

const decodePointer = Schema.decodeUnknownEffect(
  Schema.Struct({
    currentRevision: Schema.NullOr(Revision),
    updatedAt: IsoDateTime,
  }),
);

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
    : yield* decodePointer(row).pipe(Effect.mapError(() => corrupt(documentKind)));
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
  return row === undefined ? undefined : yield* persistedVersion(row, owner, documentKind);
});

export const listHistory = Effect.fn("PersonaStore.listHistory")(function* (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
  page: { readonly limit?: number; readonly beforeRevision?: Revision } = {},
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
    ${page.beforeRevision === undefined ? sql`` : sql`AND revision < ${page.beforeRevision}`}
    ORDER BY revision DESC
    LIMIT ${page.limit === undefined ? -1 : page.limit + 1}
  `;
  return yield* Effect.forEach(rows, (row) => persistedVersion(row, owner, documentKind));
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

const decodeRevision = Schema.decodeEffect(Revision);

export const listBotRevisions = Effect.fn("PersonaStore.listBotRevisions")(function* (
  botId: BotId,
  documentKind: "self_agreement" | "self_habits",
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly revision: number }>`
    SELECT revision FROM exodus_persona_versions
    WHERE owner_kind = 'bot' AND owner_id = ${botId} AND document_kind = ${documentKind}
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeRevision(row.revision).pipe(Effect.mapError(() => corrupt(documentKind))),
  );
});

export const snapshotPersonaRefs = Effect.fn("PersonaStore.snapshotPersonaRefs")(function* (
  botId: BotId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly json: string }>`
    SELECT snapshot.snapshot_json AS json
    FROM exodus_execution_snapshots AS snapshot
    JOIN exodus_execution_bindings AS binding ON binding.binding_id = snapshot.binding_id
    WHERE binding.bot_id = ${botId}
  `;
  return yield* Effect.forEach(rows, (row) =>
    decodeSnapshotRefs(row.json).pipe(
      Effect.map((snapshot) => ({
        agreement: snapshot.personaVersionRefs.selfAgreementVersion,
        habits: snapshot.personaVersionRefs.selfHabitsVersion,
      })),
      Effect.mapError(() => corrupt("self_agreement")),
    ),
  );
});

const decodeSnapshotRefs = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      personaVersionRefs: PersonaVersionRefs,
    }),
  ),
);
