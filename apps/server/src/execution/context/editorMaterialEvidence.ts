import { AuthFilesystemReadScope } from "@exodus/contracts/access";
import type {
  EditorMaterialSummaryInput,
  EditorMaterialSummaryResponse,
  ExecutionSnapshot,
} from "@exodus/contracts/execution";
import type { RunId } from "@exodus/contracts/protocol/identity";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { authorizeHumanSourceRead } from "../../access/disclosure/SourceAuthorization.ts";
import { personalDocumentTitle } from "../../access/disclosure/personalDocument.ts";
import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";
import { mainMessageSourceId } from "../../source/reader/mainMessageSources.ts";
import { CurrentFileSource } from "../../workspace/files/observation/workspaceFilePreview.ts";
import { readExecutionSnapshot } from "../binding/executionSnapshots.ts";
import { readEditorGrantRevision } from "./editorDisclosure.ts";

const MaterialEvidence = Schema.Struct({
  materialId: Schema.String,
  requestRole: Schema.Literal("user"),
  processed: Schema.Boolean,
  included: Schema.Struct({
    name: Schema.Boolean,
    selection: Schema.Boolean,
    diagnostics: Schema.Boolean,
  }),
  processing: Schema.Array(Schema.Literals(["extraction", "translation"])),
  requestAttached: Schema.Boolean,
});
const encodeEvidence = Schema.encodeEffect(Schema.fromJsonString(MaterialEvidence));
const decodeEvidence = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ editorMaterials: Schema.optionalKey(Schema.Array(MaterialEvidence)) }),
  ),
);

// No source text, transformed result, diagnostic body or prompt is retained here.
export const recordEditorMaterial = Effect.fn("EditorMaterialEvidence.record")(function* (
  runId: RunId,
  assemblyId: string,
  snapshot: ExecutionSnapshot,
  material: {
    readonly name?: string;
    readonly selection?: string;
    readonly processedSelection?: string;
    readonly diagnostics?: unknown;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const materialId = yield* random.uuidV4();
  const target = snapshot.editorDisclosure!.target;
  const evidence = {
    materialId,
    requestRole: "user" as const,
    processed: material.processedSelection !== undefined,
    included: {
      name: material.name !== undefined,
      selection: material.selection !== undefined || material.processedSelection !== undefined,
      diagnostics: material.diagnostics !== undefined,
    },
    processing: [
      ...("extractor" in target && target.extractor ? ["extraction" as const] : []),
      ...("translateSelection" in target && target.translateSelection
        ? ["translation" as const]
        : []),
    ],
    requestAttached: false,
  };
  const json = yield* encodeEvidence(evidence);
  const rows = yield* sql`
    UPDATE exodus_context_evidence
    SET evidence_json = json_insert(
      json_set(evidence_json, '$.editorMaterials',
        COALESCE(json_extract(evidence_json, '$.editorMaterials'), json('[]'))),
      '$.editorMaterials[#]', json(${json}))
    WHERE run_id = ${runId} AND assembly_id = ${assemblyId} AND status = 'prepared'
    RETURNING assembly_id
  `;
  if (rows.length !== 1) return yield* Effect.fail({ _tag: "internal_fault" } as const);
  return materialId;
});

// This receipt proves runtime attachment at the send barrier, not network delivery or model reading.
export const confirmEditorMaterialAttachment = Effect.fn("EditorMaterialEvidence.attach")(
  function* (runId: RunId, assemblyIds: readonly string[], materialId: string | undefined) {
    const snapshot = yield* readExecutionSnapshot({ runId });
    if (!snapshot?.editorDisclosure) return materialId === undefined;
    if (!materialId || assemblyIds.length === 0) return false;
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ rowId: number; itemIndex: number }>`
    SELECT e.rowid AS rowId, CAST(j.key AS INTEGER) AS itemIndex
    FROM exodus_context_evidence e, json_each(e.evidence_json, '$.editorMaterials') j
    WHERE e.run_id = ${runId} AND e.assembly_id IN ${sql.in(assemblyIds)}
      AND e.status = 'prepared' AND json_extract(j.value, '$.materialId') = ${materialId}
      AND json_extract(j.value, '$.requestAttached') = 0
  `;
    if (rows.length !== 1) return false;
    const row = rows[0]!;
    const path = `$.editorMaterials[${row.itemIndex}].requestAttached`;
    yield* sql`UPDATE exodus_context_evidence
    SET evidence_json = json_set(evidence_json, ${path}, json('true'))
    WHERE rowid = ${row.rowId}`;
    return true;
  },
);

const canView = Effect.fn("EditorMaterialEvidence.canView")(function* (
  principal: VerifiedHumanPrincipal,
  snapshot: ExecutionSnapshot,
) {
  const pin = snapshot.editorDisclosure;
  if (!pin) return false;
  const sql = yield* SqlClient.SqlClient;
  const [bot] = yield* sql`SELECT 1 FROM exodus_bots
    WHERE bot_id = ${pin.botId} AND lifecycle = 'active' AND deletion_barrier_at IS NULL`;
  if (!bot) return false;
  const source = yield* lookupFormalSource(mainMessageSourceId(pin.messageId));
  if (
    !source ||
    source.deletedAt !== null ||
    source.locator.kind !== "thread_message" ||
    source.locator.threadId !== snapshot.t3ThreadId ||
    (yield* authorizeHumanSourceRead(principal, source)).decision !== "allow"
  )
    return false;
  if ("documentId" in pin.target) {
    return (
      pin.target.ownerBotId === pin.botId &&
      (yield* personalDocumentTitle(pin.target.documentId, pin.botId)) !== undefined
    );
  }
  return (yield* readEditorGrantRevision(pin.botId, pin.target.projectId)) === pin.grantRevision;
});

export const readEditorMaterialSummary = Effect.fn("EditorMaterialEvidence.summary")(function* (
  principal: VerifiedHumanPrincipal | undefined,
  input: EditorMaterialSummaryInput,
): Effect.fn.Return<
  EditorMaterialSummaryResponse,
  | Effect.Error<ReturnType<typeof canView> | ReturnType<typeof readExecutionSnapshot>>
  | { readonly _tag: "internal_fault" },
  SqlClient.SqlClient | CurrentFileSource
> {
  if (!isVerifiedHumanPrincipal(principal) || !principal.scopes.includes(AuthFilesystemReadScope))
    return { kind: "unavailable" };
  const sql = yield* SqlClient.SqlClient;
  const file = yield* CurrentFileSource;
  const runs = yield* sql<{ runId: RunId }>`SELECT run_id AS runId FROM exodus_execution_snapshots
    WHERE json_extract(snapshot_json, '$.t3ThreadId') = ${input.threadId}
      AND json_extract(snapshot_json, '$.editorDisclosure.messageId') = ${input.messageId}
      AND run_id IS NOT NULL ORDER BY rowid`;
  if (runs.length === 0) return { kind: "unconfirmed" };
  const attempts: Array<
    Extract<EditorMaterialSummaryResponse, { kind: "summary" }>["attempts"][number]
  > = [];
  const snapshots: ExecutionSnapshot[] = [];
  for (const { runId } of runs) {
    const snapshot = yield* readExecutionSnapshot({ runId });
    if (!snapshot?.editorDisclosure || !(yield* canView(principal, snapshot)))
      return { kind: "unavailable" };
    const { target, botId } = snapshot.editorDisclosure;
    // Reuse the pinned reader; never substitute the current file or rerun a processing tool.
    if (!(yield* file.readDisclosure(target)) || !(yield* canView(principal, snapshot)))
      return { kind: "unavailable" };
    const rows = yield* sql<{ evidence: string }>`SELECT evidence_json AS evidence
      FROM exodus_context_evidence WHERE run_id = ${runId} ORDER BY rowid`;
    const materials: Array<typeof MaterialEvidence.Type> = [];
    for (const { evidence } of rows) {
      const decoded = decodeEvidence(evidence);
      if (Option.isNone(decoded)) return yield* Effect.fail({ _tag: "internal_fault" } as const);
      materials.push(...(decoded.value.editorMaterials ?? []));
    }
    const attached = materials.filter((item) => item.requestAttached);
    const actual =
      attached.length === 1 ? attached[0] : materials.length === 1 ? materials[0] : undefined;
    attempts.push({
      runId,
      botId,
      revision: target.revision,
      selection: target.selection ?? null,
      selected: {
        name: target.includeName,
        selection: target.selection !== undefined,
        diagnostics: target.diagnostics,
      },
      preparation: actual ? "prepared" : materials.length > 1 ? "ambiguous" : "unconfirmed",
      processed: actual?.processed ?? null,
      provided: attached.length === 1 ? "request_attached" : "unconfirmed",
      modelRead: "unknown",
    });
    snapshots.push(snapshot);
  }
  const allowed = yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const snapshot of snapshots) if (!(yield* canView(principal, snapshot))) return false;
      return true;
    }),
  );
  if (!allowed) return { kind: "unavailable" };
  return { kind: "summary", attempts };
});
