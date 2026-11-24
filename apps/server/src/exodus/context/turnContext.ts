import {
  PERSONA_DOCUMENT_MAX_BYTES,
  type ExecutionCallerContext,
  type PersonaVersionRefs,
  type ToolId,
} from "@t3tools/contracts/exodus";
import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ContextAssembler } from "./ContextAssembler.ts";
import type { ContextBody, ContextBudget, ContextReferenceMaterial } from "./contextMaterial.ts";

const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  totalBudget: 200_000,
  reservedOutputBudget: 16_000,
  maxPersonaDocumentChars: PERSONA_DOCUMENT_MAX_BYTES,
  maxStableSectionBudget: 80_000,
};

export class ExodusTurnPrepareError extends Schema.TaggedError<ExodusTurnPrepareError>()(
  "ExodusTurnPrepareError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `Exodus context assembly rejected the turn (${this.reason}).`;
  }
}

export const prepareExodusTurn = Effect.fn("ContextAssembler.prepareExodusTurn")(function* (input: {
  readonly caller: ExecutionCallerContext;
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly allowedToolIds: ReadonlyArray<ToolId>;
  readonly current: ContextBody;
  readonly references?: ReadonlyArray<ContextReferenceMaterial>;
  readonly budget?: ContextBudget;
}) {
  const assembler = yield* ContextAssembler;
  const result = yield* assembler.assemble({
    caller: input.caller,
    personaVersionRefs: input.personaVersionRefs,
    capabilities: { allowedToolIds: input.allowedToolIds },
    budget: input.budget ?? DEFAULT_CONTEXT_BUDGET,
    current: input.current,
    ...(input.references === undefined ? {} : { references: input.references }),
  });
  if (result.kind === "rejected") {
    return yield* new ExodusTurnPrepareError({ reason: result.rejection.kind });
  }
  return result;
});

export const assembledTurnInput = (
  turn: ProviderAdapterV2TurnInput,
  prepared: Effect.Success<ReturnType<typeof prepareExodusTurn>>,
): ProviderAdapterV2TurnInput => ({
  ...turn,
  assembledContext: {
    stablePrefix: prepared.stablePrefix,
    dynamicContext: prepared.dynamicContext,
  },
});
