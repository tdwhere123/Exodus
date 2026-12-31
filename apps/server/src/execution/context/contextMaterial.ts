import type { BindingId, BotId } from "@exodus/contracts/protocol/identity";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { PersonaTriggerSource } from "@exodus/contracts/bot";
import type { HandoffId } from "@exodus/contracts/conversation";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import type { PersonaVersionRefs, ToolId } from "@exodus/contracts/execution";
import type { SourceAuthor, SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import type * as Effect from "effect/Effect";

export interface PersonaContextMaterial {
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly publicBaseline: string | null;
  readonly aboutMe: string | null;
  readonly selfAgreement: string | null;
  readonly selfHabits: string | null;
  readonly selfHabitsTriggerSource?: PersonaTriggerSource | null;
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

export type PinnedSourceRevision = SourceRevisionRef & Pick<SourceRef, "digest">;

// Source-less references are recorded as exclusions before rendering.
export type ContextBody =
  | SourceMaterial
  | { readonly text: string; readonly source?: never; readonly author: SourceAuthor };

export type ContextReferenceMaterial = (
  | ({
      readonly category: "handoff_summary";
      readonly constituentSources?: ReadonlyArray<PinnedSourceRevision>;
      readonly summaryOriginBindingId?: BindingId;
    } & ContextBody)
  | ({
      readonly category: "room_history" | "handoff_exchange" | "explicit_reference";
    } & SourceMaterial)
) & { readonly handoffId?: HandoffId };

// All budgets count UTF-16 code units. The output reserve uses the same unit.
export interface ContextBudget {
  readonly totalBudget: number;
  readonly reservedOutputBudget: number;
  readonly maxPersonaDocumentChars: number;
  readonly maxStableSectionBudget: number;
}

export interface ContextAssemblyInput {
  readonly caller: ExecutionCallerContext;
  readonly ownedMatterId?: string;
  readonly personaVersionRefs: PersonaVersionRefs;
  readonly capabilities: { readonly allowedToolIds: ReadonlyArray<ToolId> };
  readonly budget: ContextBudget;
  readonly current: ContextBody;
  // The provider supplies each category in chronological order, oldest first.
  readonly references?: ReadonlyArray<ContextReferenceMaterial>;
}
