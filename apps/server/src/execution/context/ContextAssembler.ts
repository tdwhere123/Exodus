import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import type {
  ContextAssemblyEvidence,
  CurrentSection,
  ExcludedMaterial,
  SelectedSource,
  StableSection,
} from "./contextEvidence.ts";
import type { ContextAssemblyInput, ContextBudget, LoadPersonaContext } from "./contextMaterial.ts";
import {
  authorizeDynamicContext,
  renderCurrent,
  selectDynamicContext,
  selectedSource,
} from "./dynamicContext.ts";
import { assembleExperience } from "./experienceContext.ts";
import { buildStableContext, checkPersonaVersions, noPersonaVersions } from "./stableContext.ts";

type AssemblyRejection =
  | { readonly kind: "invalid_budget"; readonly field: keyof ContextBudget }
  | { readonly kind: "persona_load_fault" }
  | { readonly kind: "persona_version_mismatch"; readonly section: StableSection }
  | {
      readonly kind: "persona_document_limit_exceeded" | "stable_budget_exceeded";
      readonly section: StableSection | CurrentSection | "stable_prefix" | "reserved_output";
      readonly charCount: number;
      readonly limit: number;
    }
  | {
      readonly kind:
        | "authorization_fault"
        | "current_material_denied"
        | "experience_retrieval_fault";
    };

export type ContextAssemblyResult =
  | {
      readonly kind: "prepared";
      readonly stablePrefix: string;
      readonly dynamicContext: string;
      readonly currentRequest: string;
      readonly evidence: ContextAssemblyEvidence<"prepared">;
    }
  | {
      readonly kind: "rejected";
      readonly rejection: AssemblyRejection;
      readonly evidence: ContextAssemblyEvidence<"rejected">;
    };

export class PersonaContextLoader extends Context.Service<
  PersonaContextLoader,
  { readonly load: LoadPersonaContext }
>()("@exodus/server/execution/context/ContextAssembler/PersonaContextLoader") {}

export class ContextAssembler extends Context.Service<
  ContextAssembler,
  { readonly assemble: (input: ContextAssemblyInput) => Effect.Effect<ContextAssemblyResult> }
>()("@exodus/server/execution/context/ContextAssembler") {}

type EvidenceDraft = {
  assemblyId: string;
  personaVersionRefs: ContextAssemblyEvidence["personaVersionRefs"];
  stableSectionStatus: ContextAssemblyEvidence["stableSectionStatus"];
  excludedMaterials: Array<ExcludedMaterial>;
};

function buildEvidence<Status extends "prepared" | "rejected">(
  draft: EvidenceDraft,
  budget: ContextBudget,
  status: Status,
  currentRequestChars: number,
  dynamicChars: number,
  selectedSources: ReadonlyArray<SelectedSource>,
): ContextAssemblyEvidence<Status> {
  const stableSectionStatus = draft.stableSectionStatus.map((section) =>
    status === "rejected" && section.status === "included"
      ? { ...section, status: "not_included" as const }
      : section,
  );
  const stableChars = draft.stableSectionStatus.reduce(
    (sum, section) => sum + (section.status === "included" ? section.charCount : 0),
    0,
  );
  const { totalBudget, reservedOutputBudget } = budget;
  return {
    ...draft,
    status,
    stableSectionStatus,
    selectedSources,
    budgetSummary: {
      totalBudget,
      reservedOutputBudget,
      stableChars,
      currentRequestChars,
      dynamicChars,
      remainingDynamicBudget: Math.max(
        0,
        totalBudget - reservedOutputBudget - stableChars - currentRequestChars - dynamicChars,
      ),
    },
  };
}

const budgetFields = [
  "totalBudget",
  "reservedOutputBudget",
  "maxPersonaDocumentChars",
  "maxStableSectionBudget",
] as const satisfies ReadonlyArray<keyof ContextBudget>;

function allocateDynamicBudget(
  budget: ContextBudget,
  stableChars: number,
  currentChars: number,
  currentCategory: CurrentSection,
): AssemblyRejection | number {
  const { totalBudget, reservedOutputBudget, maxStableSectionBudget } = budget;
  const inputLimit = totalBudget - reservedOutputBudget;
  if (inputLimit < 0) {
    return {
      kind: "stable_budget_exceeded",
      section: "reserved_output",
      charCount: reservedOutputBudget,
      limit: totalBudget,
    };
  }
  const stableLimit = Math.min(maxStableSectionBudget, inputLimit);
  if (stableChars > stableLimit) {
    return {
      kind: "stable_budget_exceeded",
      section: "stable_prefix",
      charCount: stableChars,
      limit: stableLimit,
    };
  }
  const currentLimit = inputLimit - stableChars;
  if (currentChars > currentLimit) {
    return {
      kind: "stable_budget_exceeded",
      section: currentCategory,
      charCount: currentChars,
      limit: currentLimit,
    };
  }
  return currentLimit - currentChars;
}

const prepareStableContext = Effect.fn("ContextAssembler.prepareStableContext")(function* (
  input: ContextAssemblyInput,
  load: LoadPersonaContext,
  draft: EvidenceDraft,
) {
  let persona = null;
  if (input.caller.kind !== "ephemeral_worker") {
    const result = yield* Effect.result(load(input.caller.botId, input.personaVersionRefs));
    if (Result.isFailure(result)) return { kind: "persona_load_fault" } as const;
    persona = result.success;
    const mismatch = checkPersonaVersions(input.personaVersionRefs, persona);
    if (mismatch !== undefined) {
      return { kind: "persona_version_mismatch", section: mismatch } as const;
    }
    const { publicBaselineVersion, aboutMeVersion, selfAgreementVersion, selfHabitsVersion } =
      persona.personaVersionRefs;
    draft.personaVersionRefs = {
      publicBaselineVersion,
      aboutMeVersion,
      selfAgreementVersion,
      selfHabitsVersion,
    };
  }

  const stable = buildStableContext(input, persona);
  draft.stableSectionStatus = stable.statuses;
  const oversized = stable.statuses.find((section) => section.status === "over_document_limit");
  return oversized === undefined
    ? ({ kind: "stable", text: stable.text } as const)
    : ({
        kind: "persona_document_limit_exceeded",
        section: oversized.section,
        charCount: oversized.charCount,
        limit: input.budget.maxPersonaDocumentChars,
      } as const);
});

function buildPreparedContext(
  input: ContextAssemblyInput,
  draft: EvidenceDraft,
  category: CurrentSection,
  stablePrefix: string,
  currentRequest: string,
  dynamic: ReturnType<typeof selectDynamicContext>,
): ContextAssemblyResult {
  const sources = [
    ...dynamic.sources,
    ...selectedSource(input.current, category, currentRequest.length),
  ];
  return {
    kind: "prepared",
    stablePrefix,
    dynamicContext: dynamic.text,
    currentRequest,
    evidence: buildEvidence(
      draft,
      input.budget,
      "prepared",
      currentRequest.length,
      dynamic.text.length,
      sources,
    ),
  };
}

const make = Effect.gen(function* () {
  const { load } = yield* PersonaContextLoader;
  const authorization = yield* SourceAuthorization.SourceAuthorization;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;

  const assemble = Effect.fn("ContextAssembler.assemble")(function* (input: ContextAssemblyInput) {
    const { budget, current } = input;
    const draft: EvidenceDraft = {
      assemblyId: yield* random.uuidV4(),
      personaVersionRefs:
        input.caller.kind === "ephemeral_worker" ? noPersonaVersions : input.personaVersionRefs,
      stableSectionStatus: [],
      excludedMaterials: [],
    };
    const category = input.caller.kind === "ephemeral_worker" ? "worker_brief" : "current_request";
    let currentRequest = renderCurrent(category, current);
    const reject = (rejection: AssemblyRejection): ContextAssemblyResult => ({
      kind: "rejected",
      rejection,
      evidence: buildEvidence(draft, budget, "rejected", currentRequest.length, 0, []),
    });
    const invalidField = budgetFields.find(
      (field) => !Number.isSafeInteger(budget[field]) || budget[field] < 0,
    );
    if (invalidField !== undefined) return reject({ kind: "invalid_budget", field: invalidField });
    const stable = yield* prepareStableContext(input, load, draft);
    if (stable.kind !== "stable") return reject(stable);
    const access = yield* sql
      .withTransaction(
        authorizeDynamicContext(input, category, authorization, draft.excludedMaterials),
      )
      .pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.orElseSucceed(() => ({ kind: "authorization_fault" as const })),
      );
    if (access.kind !== "authorized") return reject(access);
    currentRequest = renderCurrent(category, access.current);
    const available = allocateDynamicBudget(
      budget,
      stable.text.length,
      currentRequest.length,
      category,
    );
    if (typeof available !== "number") return reject(available);

    const authorizedInput = { ...input, current: access.current };
    const dynamic = selectDynamicContext(
      access.authorized,
      access.current,
      available,
      draft.excludedMaterials,
    );
    const experience = yield* assembleExperience(
      authorizedInput,
      dynamic,
      available - dynamic.text.length,
      authorization,
      draft.excludedMaterials,
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql));
    if (experience.kind !== "selected") return reject(experience);

    return buildPreparedContext(
      authorizedInput,
      draft,
      category,
      stable.text,
      currentRequest,
      experience.dynamic,
    );
  });

  return ContextAssembler.of({ assemble });
});

export const layer = Layer.effect(ContextAssembler, make);
