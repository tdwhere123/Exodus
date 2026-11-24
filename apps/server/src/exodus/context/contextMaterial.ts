import type {
  BotId,
  ExecutionCallerContext,
  ExperienceResult,
  InternalFault,
  PersonaVersionRefs,
  SourceAuthor,
  SourceRef,
  SourceRevisionRef,
  ToolId,
} from "@t3tools/contracts/exodus";
import type * as Effect from "effect/Effect";

export interface PersonaContextMaterial {
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly publicBaseline: string;
  readonly aboutMe: string | null;
  readonly selfAgreement: string | null;
  readonly selfHabits: string | null;
}

export type LoadPersonaContext = (
  botId: BotId,
  versions: PersonaVersionRefs,
) => Effect.Effect<PersonaContextMaterial, InternalFault>;

type SourceMaterial = {
  readonly text: string;
  // Trusted providers obtain metadata and text from the same formal source revision.
  readonly source: SourceRef;
};

// Source-less text must originate with the current author or trusted handoff generator.
export type ContextBody =
  | SourceMaterial
  | { readonly text: string; readonly source?: never; readonly author: SourceAuthor };

export type ContextReferenceMaterial =
  | ({ readonly category: "handoff_summary" } & ContextBody)
  | ({
      readonly category: "room_history" | "explicit_reference" | "experience_excerpt";
    } & SourceMaterial);

type ExperienceMaterial =
  | Extract<ExperienceResult, { kind: "disabled" }>
  | (Extract<ExperienceResult, { kind: "retrieved" }> & {
      // Retrieval yields revision identities. The host resolves them through the formal source owner.
      readonly resolveSource: (
        ref: SourceRevisionRef,
      ) => Effect.Effect<SourceRef | undefined, InternalFault>;
    });

// All budgets count UTF-16 code units. The output reserve uses the same unit.
export interface ContextBudget {
  readonly totalBudget: number;
  readonly reservedOutputBudget: number;
  readonly maxPersonaDocumentChars: number;
  readonly maxStableSectionBudget: number;
}

export interface ContextAssemblyInput {
  readonly caller: ExecutionCallerContext;
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly capabilities: { readonly allowedToolIds: ReadonlyArray<ToolId> };
  readonly budget: ContextBudget;
  readonly current: ContextBody;
  // The provider supplies each category in chronological order, oldest first.
  readonly references?: ReadonlyArray<ContextReferenceMaterial>;
  readonly experience?: ExperienceMaterial;
}
