import type { RunId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type {
  ExecutionSnapshotId,
  AuthorizationDenyReason,
  PersonaVersionRefs,
  SourceRevisionRef,
} from "@t3tools/contracts/exodus";

import type { ContextReferenceMaterial } from "./contextMaterial.ts";

export type StableSection =
  | "identity_and_scene"
  | "public_baseline"
  | "about_me"
  | "self_agreement"
  | "self_habits"
  | "capabilities";

export type CurrentSection = "current_request" | "worker_brief";
export type DynamicSection = ContextReferenceMaterial["category"] | CurrentSection;

export interface StableSectionStatus {
  readonly section: StableSection;
  readonly status: "included" | "omitted" | "over_document_limit" | "not_included";
  readonly charCount: number;
}

export type SelectedSource = SourceRevisionRef & {
  readonly category: DynamicSection;
  readonly charCount: number;
};

export type ExcludedMaterial = (SourceRevisionRef | { readonly materialKey: string }) & {
  readonly category: DynamicSection;
  readonly reason:
    | "duplicate_source"
    | "budget_exceeded"
    | "source_unavailable"
    | "deleted"
    | "revision_mismatch"
    | "digest_mismatch"
    | "internal_fault"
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

export type ContextAssemblyStatus = "prepared" | "submitted" | "unknown";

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

export function recordContextSubmission<Status extends "submitted" | "unknown">(
  evidence: ContextAssemblyEvidence<"prepared">,
  status: Status,
): ContextAssemblyEvidence<Status> {
  return { ...evidence, status };
}

const EvidenceJson = Schema.fromJsonString(Schema.Unknown);
const encodeEvidence = Schema.encodeEffect(EvidenceJson);

export const persistContextEvidence = Effect.fn("ContextAssemblyEvidence.persist")(function* (
  runId: RunId,
  snapshotId: ExecutionSnapshotId,
  evidence: ContextAssemblyEvidence,
  rejection?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const json = yield* encodeEvidence(evidence);
  yield* sql`
    INSERT INTO exodus_context_evidence (run_id, snapshot_id, assembly_id, status, rejection, evidence_json)
    VALUES (${runId}, ${snapshotId}, ${evidence.assemblyId}, ${evidence.status},
      ${rejection ?? null}, ${json})
    ON CONFLICT (run_id, snapshot_id, assembly_id) DO UPDATE SET
      status = excluded.status,
      evidence_json = excluded.evidence_json
    WHERE exodus_context_evidence.status = 'prepared'
  `;
});

export const readContextEvidence = Effect.fn("ContextAssemblyEvidence.read")(function* (
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly evidence_json: string; readonly rejection: string | null }>`
    SELECT evidence_json, rejection FROM exodus_context_evidence
    WHERE run_id = ${runId} ORDER BY rowid
  `;
  return rows.map((row) => ({
    ...(JSON.parse(row.evidence_json) as ContextAssemblyEvidence),
    rejection: row.rejection,
  }));
});
