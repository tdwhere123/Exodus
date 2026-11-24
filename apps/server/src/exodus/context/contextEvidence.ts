import type {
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
