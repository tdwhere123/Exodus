import type { SourceId, SourceRevisionRef } from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type * as SourceAuthorization from "../authorization/SourceAuthorization.ts";
import type {
  CurrentSection,
  DynamicSection,
  ExcludedMaterial,
  SelectedSource,
} from "./contextEvidence.ts";
import type {
  ContextAssemblyInput,
  ContextBody,
  ContextReferenceMaterial,
} from "./contextMaterial.ts";
import { renderSection } from "./stableContext.ts";

const referencePriority = {
  handoff_summary: 0,
  room_history: 1,
  explicit_reference: 2,
  experience_excerpt: 3,
} satisfies Record<ContextReferenceMaterial["category"], number>;

function sourceIdentity({ sourceId, revision }: SourceRevisionRef): SourceRevisionRef {
  return { sourceId, revision };
}

function attributedText(material: ContextBody) {
  const author = material.source === undefined ? material.author : material.source.author;
  return JSON.stringify({
    author:
      author.kind === "bot" ? { kind: author.kind, botId: author.botId } : { kind: author.kind },
    source: material.source === undefined ? undefined : sourceIdentity(material.source),
    text: material.text,
  });
}

interface Candidate<Category extends DynamicSection = DynamicSection> {
  readonly material: ContextBody;
  readonly index: number;
  readonly category: Category;
}

export function renderCurrent(category: CurrentSection, material: ContextBody) {
  const body =
    material.source === undefined && material.author.kind === "user"
      ? material.text
      : attributedText(material);
  return renderSection(category, body);
}

function exclude(
  { material, category, index }: Candidate,
  reason: ExcludedMaterial["reason"],
): ExcludedMaterial {
  const identity =
    material.source === undefined
      ? { materialKey: `${category}:${index}` }
      : sourceIdentity(material.source);
  return { ...identity, category, reason };
}

export function selectedSource(
  { source }: ContextBody,
  category: DynamicSection,
  charCount: number,
): ReadonlyArray<SelectedSource> {
  return source === undefined ? [] : [{ ...sourceIdentity(source), category, charCount }];
}

const resolveExperience = Effect.fn("ContextAssembler.resolveExperience")(function* (
  experience: ContextAssemblyInput["experience"],
  references: Array<ContextReferenceMaterial>,
  excluded: Array<ExcludedMaterial>,
) {
  if (experience?.kind !== "retrieved") return true;
  for (const fragment of experience.fragments) {
    const resolved = yield* Effect.result(experience.resolveSource(fragment.source));
    const identity = {
      ...sourceIdentity(fragment.source),
      category: "experience_excerpt",
    } as const;
    if (Result.isFailure(resolved)) {
      excluded.push({ ...identity, reason: "internal_fault" });
      return false;
    }
    const source = resolved.success;
    if (source?.sourceId !== identity.sourceId || source.revision !== identity.revision) {
      excluded.push({ ...identity, reason: "source_unavailable" });
    } else {
      references.push({ category: identity.category, source, text: fragment.text });
    }
  }
  return true;
});

const checkMaterial = Effect.fn("ContextAssembler.authorizeMaterial")(function* (
  caller: ContextAssemblyInput["caller"],
  authorizeSourceRead: SourceAuthorization.SourceAuthorization["Service"]["authorizeSourceRead"],
  candidate: Candidate,
) {
  const { source } = candidate.material;
  if (source === undefined) return undefined;
  const result = yield* Effect.result(authorizeSourceRead(caller, source));
  if (Result.isFailure(result)) return exclude(candidate, "internal_fault");
  if (result.success.decision === "deny") return exclude(candidate, result.success.reason);
  if (source.deletedAt !== null) return exclude(candidate, "source_unavailable");
  return undefined;
});

type ReferenceCandidate = Candidate<ContextReferenceMaterial["category"]>;

export const authorizeDynamicContext = Effect.fn("ContextAssembler.authorizeDynamicContext")(
  function* (
    input: ContextAssemblyInput,
    currentCategory: CurrentSection,
    authorizeSourceRead: SourceAuthorization.SourceAuthorization["Service"]["authorizeSourceRead"],
    excluded: Array<ExcludedMaterial>,
  ) {
    const references = [...(input.references ?? [])];
    if (!(yield* resolveExperience(input.experience, references, excluded))) {
      return { kind: "experience_resolution_fault" } as const;
    }
    const current = yield* checkMaterial(input.caller, authorizeSourceRead, {
      material: input.current,
      category: currentCategory,
      index: 0,
    });
    if (current !== undefined) {
      excluded.push(current);
      return {
        kind:
          current.reason === "internal_fault" ? "authorization_fault" : "current_material_denied",
      } as const;
    }

    const authorized: Array<ReferenceCandidate> = [];
    for (const [index, material] of references.entries()) {
      const candidate = { material, category: material.category, index };
      const denial = yield* checkMaterial(input.caller, authorizeSourceRead, candidate);
      if (denial === undefined) {
        authorized.push(candidate);
      } else {
        excluded.push(denial);
        if (denial.reason === "internal_fault") return { kind: "authorization_fault" } as const;
      }
    }
    return { kind: "authorized", authorized } as const;
  },
);

function deduplicateReferences(
  authorized: ReadonlyArray<ReferenceCandidate>,
  current: ContextBody,
  excluded: Array<ExcludedMaterial>,
) {
  const ordered = authorized.toSorted(
    (a, b) => referencePriority[a.category] - referencePriority[b.category],
  );
  const seen = new Set<SourceId>();
  if (current.source !== undefined) seen.add(current.source.sourceId);
  return ordered.filter((candidate) => {
    const { source } = candidate.material;
    if (source === undefined) return true;
    // A canonical source can occupy only one slot, even when candidates offer different revisions.
    if (seen.has(source.sourceId)) {
      excluded.push(exclude(candidate, "duplicate_source"));
      return false;
    }
    seen.add(source.sourceId);
    return true;
  });
}

export function selectDynamicContext(
  authorized: ReadonlyArray<ReferenceCandidate>,
  current: ContextBody,
  budget: number,
  excluded: Array<ExcludedMaterial>,
) {
  const rendered = deduplicateReferences(authorized, current, excluded).map((candidate) => ({
    candidate,
    text: renderSection(
      candidate.category,
      `Attributed reference material.\n${attributedText(candidate.material)}`,
    ),
  }));
  let used = rendered.reduce((total, { text }) => total + text.length, 0);
  const trimmed = new Set<number>();
  const evictionOrder = rendered.toSorted(
    (a, b) => referencePriority[b.candidate.category] - referencePriority[a.candidate.category],
  );
  for (const { candidate, text } of evictionOrder) {
    if (used <= budget) break;
    used -= text.length;
    trimmed.add(candidate.index);
    excluded.push(exclude(candidate, "budget_exceeded"));
  }

  const selected = rendered.filter(({ candidate }) => !trimmed.has(candidate.index));
  return {
    text: selected.map(({ text }) => text).join(""),
    sources: selected.flatMap(({ candidate, text }) =>
      selectedSource(candidate.material, candidate.category, text.length),
    ),
  };
}
