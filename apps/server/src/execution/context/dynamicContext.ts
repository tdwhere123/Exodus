import { mayReplayPersonalReadBindingInTx } from "../../access/personal-read/personalReadHistory.ts";
import type { ProjectId, BindingId, SourceId } from "@exodus/contracts/protocol/identity";
import type { HandoffId } from "@exodus/contracts/conversation";
import type { SourceRef, SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { lookupFormalSource } from "../../source/reader/SourceReader.ts";

import type * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { verifyLiveSourceDisclosureInTx } from "../../access/disclosure/sourceDisclosureStore.ts";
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
  PinnedSourceRevision,
} from "./contextMaterial.ts";
import { renderSection } from "./stableContext.ts";

const referencePriority = {
  handoff_summary: 0,
  room_history: 1,
  handoff_exchange: 1,
  explicit_reference: 2,
} satisfies Record<ContextReferenceMaterial["category"], number>;

export function sourceIdentity({ sourceId, revision }: SourceRevisionRef): SourceRevisionRef {
  return { sourceId, revision };
}

function attributedText(material: ContextBody) {
  const author = material.source === undefined ? material.author : material.source.author;
  return JSON.stringify({
    author,
    source: material.source === undefined ? undefined : sourceIdentity(material.source),
    text: material.text,
  });
}

interface Candidate<Category extends DynamicSection = DynamicSection> {
  readonly material: ContextBody;
  readonly index: number;
  readonly category: Category;
  readonly constituentSources?: ReadonlyArray<PinnedSourceRevision>;
  readonly summaryOriginBindingId?: BindingId;
  readonly handoffId?: HandoffId;
}

export type Authorization = Pick<
  SourceAuthorization.SourceAuthorization["Service"],
  "authorizeSourceRead" | "authorizeProjectAccess"
>;

export const authorizeSummaryOriginBinding = Effect.fn(
  "ContextAssembler.authorizeSummaryOriginBinding",
)(function* (
  caller: ContextAssemblyInput["caller"],
  authorization: Authorization,
  bindingId: BindingId,
) {
  const sql = yield* SqlClient.SqlClient;
  const origin = yield* Effect.result(sql<{
    readonly projectId: ProjectId | null;
    readonly status: string;
  }>`
      SELECT project_id AS projectId, status FROM exodus_execution_bindings
      WHERE binding_id = ${bindingId}
      LIMIT 1
    `);
  if (Result.isFailure(origin)) return "internal_fault" as const;
  const binding = origin.success[0];
  if (binding === undefined) return "binding_invalidated" as const;
  const personal = yield* Effect.result(mayReplayPersonalReadBindingInTx(caller, bindingId));
  if (Result.isFailure(personal)) return "internal_fault" as const;
  if (!personal.success) return "binding_invalidated" as const;
  const projects = new Set<ProjectId>();
  if (binding.projectId != null) projects.add(binding.projectId);
  const dependencies = yield* Effect.result(sql<{ readonly projectId: ProjectId }>`
      SELECT project_id AS projectId FROM exodus_binding_source_dependencies
      WHERE binding_id = ${bindingId} ORDER BY project_id
    `);
  if (Result.isFailure(dependencies)) return "internal_fault" as const;
  for (const { projectId } of dependencies.success) projects.add(projectId);
  for (const projectId of projects) {
    const scope = yield* Effect.result(authorization.authorizeProjectAccess(caller, projectId));
    if (Result.isFailure(scope)) return "internal_fault" as const;
    if (scope.success.decision === "deny") return scope.success.reason;
  }
  if (binding.status !== "valid") return "binding_invalidated" as const;
  return "ok" as const;
});

export const authorizePinnedSource = Effect.fn("ContextAssembler.authorizePinnedSource")(function* (
  caller: ContextAssemblyInput["caller"],
  authorization: Authorization,
  source: SourceRevisionRef & Partial<Pick<SourceRef, "digest">>,
  protectOrigin = false,
) {
  const lookup = yield* Effect.result(lookupFormalSource(source.sourceId));
  if (Result.isFailure(lookup)) return "internal_fault" as const;
  const live = lookup.success;
  if (live === undefined) return "source_unavailable" as const;
  if (live.deletedAt !== null) return "deleted" as const;
  if (live.revision !== source.revision) return "revision_mismatch" as const;
  if (source.digest !== undefined && live.digest !== source.digest)
    return "digest_mismatch" as const;
  if (live.owner.kind === "user_private") {
    if (caller.kind === "room_member") {
      return "source_scope_denied" as const;
    }
    const disclosure = yield* Effect.result(
      verifyLiveSourceDisclosureInTx({
        targetBotId: caller.botId,
        source: live,
      }),
    );
    if (Result.isFailure(disclosure)) return "internal_fault" as const;
    if (disclosure.success.decision === "deny") return disclosure.success.reason;
  }
  const result = yield* Effect.result(authorization.authorizeSourceRead(caller, live));
  if (Result.isFailure(result)) return "internal_fault" as const;
  if (result.success.decision === "deny") return result.success.reason;
  if (protectOrigin && live.locator.kind === "thread_message") {
    const sql = yield* SqlClient.SqlClient;
    const origin = yield* Effect.result(sql<{
      readonly bindingId: BindingId;
    }>`
        SELECT binding_id AS bindingId FROM exodus_execution_bindings
        WHERE thread_id = ${live.locator.threadId}
      `);
    if (Result.isFailure(origin)) return "internal_fault" as const;
    const binding = origin.success[0];
    if (binding === undefined) return "binding_invalidated" as const;
    const scope = yield* authorizeSummaryOriginBinding(caller, authorization, binding.bindingId);
    if (scope !== "ok") return scope;
  }
  return live;
});

export function renderCurrent(category: CurrentSection, material: ContextBody) {
  if (material.source?.author.kind === "user") {
    const attribution = JSON.stringify({
      author: material.source.author,
      source: sourceIdentity(material.source),
    });
    return renderSection(category, `${attribution}\n\n${material.text}`);
  }
  const body =
    material.source === undefined && material.author.kind === "user"
      ? material.text
      : attributedText(material);
  return renderSection(category, body);
}

export function renderReference(category: DynamicSection, material: ContextBody) {
  return renderSection(category, `Attributed reference material.\n${attributedText(material)}`);
}

function exclude(
  { material, category, index, handoffId }: Candidate,
  reason: ExcludedMaterial["reason"],
): ExcludedMaterial {
  const identity =
    material.source === undefined
      ? { materialKey: `${category}:${index}` }
      : sourceIdentity(material.source);
  return { ...identity, category, reason, ...(handoffId === undefined ? {} : { handoffId }) };
}

export function selectedSource(
  { source }: ContextBody,
  category: DynamicSection,
  charCount: number,
): ReadonlyArray<SelectedSource> {
  return source === undefined ? [] : [{ ...sourceIdentity(source), category, charCount }];
}

const authorizeSummarySources = Effect.fn("ContextAssembler.authorizeSummarySources")(function* (
  caller: ContextAssemblyInput["caller"],
  authorization: Authorization,
  candidate: Candidate,
  constituents: ReadonlyArray<PinnedSourceRevision>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const failures: Array<ExcludedMaterial> = [];
        for (const constituent of constituents) {
          const live = yield* authorizePinnedSource(caller, authorization, constituent, true);
          if (typeof live === "string") {
            failures.push({
              ...sourceIdentity(constituent),
              category: candidate.category,
              reason: live,
              mixedSummary: true,
              ...(candidate.handoffId === undefined ? {} : { handoffId: candidate.handoffId }),
            });
          }
        }
        if (candidate.summaryOriginBindingId !== undefined) {
          const originStatus = yield* authorizeSummaryOriginBinding(
            caller,
            authorization,
            candidate.summaryOriginBindingId,
          );
          if (originStatus !== "ok") {
            failures.push({
              ...exclude(candidate, originStatus),
              mixedSummary: true,
            });
          }
        }
        // A summary that cannot be disclosed must not leave partial replay dependencies.
        if (failures.length > 0)
          return yield* Effect.fail({ _tag: "summary_denied", failures } as const);
        return failures;
      }),
    )
    .pipe(
      Effect.catchTags({
        summary_denied: ({ failures }) => Effect.succeed(failures),
        SqlError: () =>
          Effect.succeed([
            { ...exclude(candidate, "internal_fault"), mixedSummary: true } as const,
          ]),
      }),
    );
});

const authorizeReferenceSource = Effect.fn("ContextAssembler.authorizeReferenceSource")(function* (
  caller: ContextAssemblyInput["caller"],
  authorization: Authorization,
  source: SourceRevisionRef & Partial<Pick<SourceRef, "digest">>,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql
    .withTransaction(
      authorizePinnedSource(caller, authorization, source, true).pipe(
        Effect.filterOrFail(
          (result) => typeof result !== "string",
          (reason) => ({ _tag: "reference_denied", reason }) as const,
        ),
      ),
    )
    .pipe(
      Effect.catchTags({
        reference_denied: ({ reason }) => Effect.succeed(reason),
        SqlError: () => Effect.succeed("internal_fault" as const),
      }),
    );
});

const authorizeMaterial = Effect.fn("ContextAssembler.authorizeMaterial")(function* <
  Category extends DynamicSection,
>(
  caller: ContextAssemblyInput["caller"],
  authorization: Authorization,
  candidate: Candidate<Category>,
) {
  const { source } = candidate.material;
  if (candidate.constituentSources !== undefined) {
    if (candidate.constituentSources.length === 0) {
      return { ...exclude(candidate, "unverified_handoff_source"), mixedSummary: true } as const;
    }
    const failures = yield* authorizeSummarySources(
      caller,
      authorization,
      candidate,
      candidate.constituentSources,
    );
    if (failures.length > 0) return { failures } as const;
  }
  if (source === undefined && candidate.category === "handoff_summary") {
    return candidate.constituentSources === undefined
      ? exclude(candidate, "unverified_handoff_source")
      : ({ kind: "authorized", candidate } as const);
  }
  if (source === undefined) return { kind: "authorized", candidate } as const;
  const protectOrigin =
    candidate.handoffId !== undefined || candidate.category === "explicit_reference";
  const live = yield* protectOrigin
    ? authorizeReferenceSource(caller, authorization, source)
    : authorizePinnedSource(caller, authorization, source);
  if (typeof live === "string") return exclude(candidate, live);
  return {
    kind: "authorized",
    candidate: { ...candidate, material: { text: candidate.material.text, source: live } },
  } as const;
});

type ReferenceCandidate = Candidate<ContextReferenceMaterial["category"]>;

export const authorizeDynamicContext = Effect.fn("ContextAssembler.authorizeDynamicContext")(
  function* (
    input: ContextAssemblyInput,
    currentCategory: CurrentSection,
    authorization: Authorization,
    excluded: Array<ExcludedMaterial>,
  ) {
    const current = yield* authorizeMaterial(input.caller, authorization, {
      material: input.current,
      category: currentCategory,
      index: 0,
    });
    if (!("candidate" in current)) {
      const failures = "failures" in current ? current.failures : [current];
      excluded.push(...failures);
      return {
        kind: failures.some(({ reason }) => reason === "internal_fault")
          ? "authorization_fault"
          : "current_material_denied",
      } as const;
    }

    const authorized: Array<ReferenceCandidate> = [];
    for (const [index, material] of (input.references ?? []).entries()) {
      const candidate = {
        material,
        category: material.category,
        index,
        ...(material.handoffId === undefined ? {} : { handoffId: material.handoffId }),
        ...(material.category === "handoff_summary" && material.constituentSources !== undefined
          ? { constituentSources: material.constituentSources }
          : {}),
        ...(material.category === "handoff_summary" && material.summaryOriginBindingId !== undefined
          ? { summaryOriginBindingId: material.summaryOriginBindingId }
          : {}),
      };
      const denial = yield* authorizeMaterial(input.caller, authorization, candidate);
      if ("candidate" in denial) {
        authorized.push(denial.candidate);
      } else {
        const failures = "failures" in denial ? denial.failures : [denial];
        excluded.push(...failures);
        if (failures.some(({ reason }) => reason === "internal_fault")) {
          return { kind: "authorization_fault" } as const;
        }
      }
    }
    return { kind: "authorized", authorized, current: current.candidate.material } as const;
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
    text: renderReference(candidate.category, candidate.material),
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
    const omission = exclude(candidate, "budget_exceeded");
    if (candidate.constituentSources === undefined) {
      excluded.push(omission);
    } else {
      for (const source of candidate.constituentSources) {
        excluded.push({ ...omission, ...sourceIdentity(source) });
      }
    }
  }

  const selected = rendered.filter(({ candidate }) => !trimmed.has(candidate.index));
  return {
    text: selected.map(({ text }) => text).join(""),
    sources: selected.flatMap(({ candidate, text }) => {
      const sources =
        candidate.constituentSources?.map((source) => ({
          ...sourceIdentity(source),
          category: candidate.category,
          charCount: text.length,
        })) ?? selectedSource(candidate.material, candidate.category, text.length);
      const { handoffId } = candidate;
      return handoffId === undefined
        ? sources
        : sources.map((source) => ({ ...source, handoffId }));
    }),
  };
}
