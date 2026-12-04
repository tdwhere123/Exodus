import { Revision, SourceId, type RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { HandoffId } from "@exodus/contracts/conversation";
import type { ExecutionSnapshotId, PersonaVersionRefs } from "@exodus/contracts/execution";
import type { AuthorizationDenyReason } from "@exodus/contracts/access";
import type { SourceRevisionRef } from "@exodus/contracts/source";

import type { ContextReferenceMaterial } from "./contextMaterial.ts";

export type StableSection =
  | "identity_and_scene"
  | "public_baseline"
  | "about_me"
  | "self_agreement"
  | "self_habits"
  | "capabilities";

export type CurrentSection = "current_request" | "worker_brief";
export type DynamicSection = ContextReferenceMaterial["category"] | CurrentSection | "experience";

export interface StableSectionStatus {
  readonly section: StableSection;
  readonly status: "included" | "omitted" | "over_document_limit" | "not_included";
  readonly charCount: number;
}

export type SelectedSource = SourceRevisionRef & {
  readonly category: DynamicSection;
  readonly charCount: number;
  readonly handoffId?: HandoffId;
};

export type ExcludedMaterial = (SourceRevisionRef | { readonly materialKey: string }) & {
  readonly category: DynamicSection;
  readonly mixedSummary?: true;
  readonly handoffId?: HandoffId;
  readonly reason:
    | "duplicate_source"
    | "budget_exceeded"
    | "source_unavailable"
    | "unverified_handoff_source"
    | "deleted"
    | "revision_mismatch"
    | "digest_mismatch"
    | "internal_fault"
    | "experience_unavailable"
    | "not_user_private"
    | "source_deleted"
    | "bot_not_active"
    | "disclosure_missing"
    | "disclosure_revoked"
    | "disclosure_expired"
    | "rule_scope_mismatch"
    | AuthorizationDenyReason;
};

export interface BudgetSummary {
  readonly totalBudget: number;
  readonly reservedOutputBudget: number;
  readonly stableChars: number;
  readonly currentRequestChars: number;
  readonly dynamicChars: number;
  readonly remainingDynamicBudget: number;
}

type ContextAssemblyStatus = "prepared" | "rejected" | "submitted" | "unknown";

export interface ContextAssemblyEvidence<
  Status extends ContextAssemblyStatus = ContextAssemblyStatus,
> {
  readonly assemblyId: string;
  readonly status: Status;
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly stableSectionStatus: ReadonlyArray<StableSectionStatus>;
  readonly selectedSources: ReadonlyArray<SelectedSource>;
  readonly excludedMaterials: ReadonlyArray<ExcludedMaterial>;
  readonly budgetSummary: BudgetSummary;
}

const EvidenceJson = Schema.fromJsonString(Schema.Unknown);
const encodeEvidence = Schema.encodeEffect(EvidenceJson);
const PreparedEvidenceSelection = Schema.fromJsonString(
  Schema.Struct({
    selectedSources: Schema.Array(
      Schema.Struct({
        sourceId: SourceId,
        revision: Revision,
        handoffId: Schema.optionalKey(HandoffId),
      }),
    ),
  }),
);
const decodePreparedEvidenceSelection = Schema.decodeUnknownOption(PreparedEvidenceSelection);

export const readPreparedSelectedSources = Effect.fn(
  "ContextAssemblyEvidence.readPreparedSelectedSources",
)(function* (runId: RunId, assemblyIds: readonly string[]) {
  if (assemblyIds.length === 0) return { ok: true as const, sources: [] };
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly evidence_json: string }>`
    SELECT evidence_json FROM exodus_context_evidence
    WHERE run_id = ${runId} AND status = 'prepared' AND assembly_id IN ${sql.in(assemblyIds)}
  `;
  const sources: Array<{
    readonly sourceId: SourceId;
    readonly revision: Revision;
    readonly handoffId?: HandoffId;
  }> = [];
  for (const row of rows) {
    const decoded = decodePreparedEvidenceSelection(row.evidence_json);
    if (Option.isNone(decoded)) return { ok: false as const };
    for (const item of decoded.value.selectedSources) {
      sources.push(item);
    }
  }
  return { ok: true as const, sources };
});

export const persistContextEvidence = Effect.fn("ContextAssemblyEvidence.persist")(function* (
  runId: RunId,
  snapshotId: ExecutionSnapshotId,
  evidence: ContextAssemblyEvidence,
  rejection?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { status, ...details } = evidence;
  const json = yield* encodeEvidence(details);
  yield* sql`
    INSERT INTO exodus_context_evidence (run_id, snapshot_id, assembly_id, status, rejection, evidence_json)
    VALUES (${runId}, ${snapshotId}, ${evidence.assemblyId}, ${status},
      ${rejection ?? null}, ${json})
  `;
});

export const settlePreparedContextEvidence = Effect.fn("ContextAssemblyEvidence.settle")(function* (
  runId: RunId,
  status: "submitted" | "unknown",
  assemblyIds: readonly string[],
) {
  if (assemblyIds.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE exodus_context_evidence SET status = ${status}
    WHERE run_id = ${runId} AND status = 'prepared' AND assembly_id IN ${sql.in(assemblyIds)}
  `;
});

export const readContextEvidence = Effect.fn("ContextAssemblyEvidence.read")(function* (
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly evidence_json: string;
    readonly status: ContextAssemblyStatus;
    readonly rejection: string | null;
  }>`
    SELECT evidence_json, status, rejection FROM exodus_context_evidence
    WHERE run_id = ${runId} ORDER BY rowid
  `;
  return rows.map((row) => ({
    ...(JSON.parse(row.evidence_json) as Omit<ContextAssemblyEvidence, "status">),
    status: row.status,
    rejection: row.rejection,
  }));
});
