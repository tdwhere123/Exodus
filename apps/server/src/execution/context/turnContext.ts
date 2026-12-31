import { PERSONA_DOCUMENT_MAX_BYTES } from "@exodus/contracts/bot";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { PersonaVersionRefs, ToolId } from "@exodus/contracts/execution";
import type { ProviderAdapterV2TurnInput } from "../policy/runtime/providerRuntimeTypes.ts";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ContextAssembler, type ContextAssemblyResult } from "./ContextAssembler.ts";
import type { ContextAssemblyEvidence } from "./contextEvidence.ts";
import type { ContextBody, ContextBudget, ContextReferenceMaterial } from "./contextMaterial.ts";

const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  totalBudget: 200_000,
  reservedOutputBudget: 16_000,
  maxPersonaDocumentChars: PERSONA_DOCUMENT_MAX_BYTES,
  maxStableSectionBudget: 80_000,
};

export const rejectedTurnEvidence = (
  personaVersionRefs: PersonaVersionRefs,
  budget = DEFAULT_CONTEXT_BUDGET,
): ContextAssemblyEvidence<"rejected"> => ({
  assemblyId: uuidV4Unsafe(),
  status: "rejected",
  personaVersionRefs,
  stableSectionStatus: [],
  selectedSources: [],
  excludedMaterials: [],
  budgetSummary: {
    totalBudget: budget.totalBudget,
    reservedOutputBudget: budget.reservedOutputBudget,
    stableChars: 0,
    currentRequestChars: 0,
    dynamicChars: 0,
    remainingDynamicBudget: 0,
  },
});

export class ExodusTurnPrepareError extends Schema.TaggedError<ExodusTurnPrepareError>()(
  "ExodusTurnPrepareError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Exodus context assembly rejected the turn (${this.reason}).`;
  }
}

export const assembleExodusTurn = Effect.fn("ContextAssembler.assembleExodusTurn")(
  function* (input: {
    readonly caller: ExecutionCallerContext;
    readonly ownedMatterId?: string;
    readonly personaVersionRefs: PersonaVersionRefs;
    readonly allowedToolIds: ReadonlyArray<ToolId>;
    readonly current: ContextBody;
    readonly references?: ReadonlyArray<ContextReferenceMaterial>;
    readonly budget?: ContextBudget;
  }) {
    const assembler = yield* ContextAssembler;
    return yield* assembler.assemble({
      caller: input.caller,
      ...(input.ownedMatterId === undefined ? {} : { ownedMatterId: input.ownedMatterId }),
      personaVersionRefs: input.personaVersionRefs,
      capabilities: { allowedToolIds: input.allowedToolIds },
      budget: input.budget ?? DEFAULT_CONTEXT_BUDGET,
      current: input.current,
      ...(input.references === undefined ? {} : { references: input.references }),
    });
  },
);

export const assembledTurnInput = <
  T extends { readonly assembledContext?: ProviderAdapterV2TurnInput["assembledContext"] },
>(
  turn: T,
  prepared: Extract<ContextAssemblyResult, { kind: "prepared" }>,
): T => ({
  ...turn,
  assembledContext: {
    assemblyId: prepared.evidence.assemblyId,
    stablePrefix: prepared.stablePrefix,
    dynamicContext: prepared.dynamicContext,
    currentRequest: prepared.currentRequest,
  },
});
