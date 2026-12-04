import type { ExperienceFragment, ExperienceQuery, SourceOwner } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ExperienceRetrievalPolicy,
  ExperiencePort as ExperiencePortService,
} from "../../source/experience/ExperiencePort.ts";
import type { ExcludedMaterial } from "./contextEvidence.ts";
import type { ContextAssemblyInput } from "./contextMaterial.ts";
import {
  authorizePinnedSource,
  renderReference,
  sourceIdentity,
  type Authorization,
  type selectDynamicContext,
} from "./dynamicContext.ts";

const experienceKinds = { bot_main: "main", room_member: "room", bot_fork: "fork" } as const;
const maxFragments = 16;

type DynamicSelection = ReturnType<typeof selectDynamicContext>;

const selectExperienceFragments = Effect.fn("ContextAssembler.selectExperienceFragments")(
  function* (
    { caller, current }: Pick<ContextAssemblyInput, "caller" | "current">,
    fragments: ReadonlyArray<ExperienceFragment>,
    dynamic: DynamicSelection,
    maxChars: number,
    authorization: Authorization,
    excluded: Array<ExcludedMaterial>,
  ) {
    const sql = yield* SqlClient.SqlClient;
    const seen = new Set(dynamic.sources.map(({ sourceId }) => sourceId));
    if (current.source !== undefined) seen.add(current.source.sourceId);
    const sources = [...dynamic.sources];
    let text = "";
    for (const fragment of fragments.slice(0, maxFragments)) {
      const source = sourceIdentity(fragment.source);
      const category = "experience";
      // Authorization can register project dependencies. Roll them back for omitted fragments.
      const candidate = yield* Effect.result(
        sql.withTransaction(
          Effect.gen(function* () {
            const live = yield* authorizePinnedSource(caller, authorization, source, true);
            if (typeof live === "string") return yield* Effect.fail(live);
            if (seen.has(source.sourceId)) return yield* Effect.fail("duplicate_source" as const);
            const remaining = maxChars - text.length;
            if (fragment.text.length > remaining)
              return yield* Effect.fail("budget_exceeded" as const);
            const rendered = renderReference(category, { source: live, text: fragment.text });
            return rendered.length <= remaining
              ? rendered
              : yield* Effect.fail("budget_exceeded" as const);
          }),
        ),
      );
      if (Result.isFailure(candidate)) {
        const reason = typeof candidate.failure === "string" ? candidate.failure : "internal_fault";
        excluded.push({ ...source, category, reason });
        if (reason === "internal_fault") {
          return yield* Effect.fail({ _tag: "experience_authorization_fault" } as const);
        }
        continue;
      }
      seen.add(source.sourceId);
      text += candidate.success;
      sources.push({ ...source, category, charCount: candidate.success.length });
    }
    return { kind: "selected", dynamic: { text: dynamic.text + text, sources } } as const;
  },
);

export const assembleExperience = Effect.fn("ContextAssembler.assembleExperience")(function* (
  input: Pick<ContextAssemblyInput, "caller" | "current">,
  dynamic: DynamicSelection,
  maxChars: number,
  authorization: Authorization,
  excluded: Array<ExcludedMaterial>,
) {
  const { caller, current } = input;
  const selection = { kind: "selected", dynamic } as const;
  if (caller.kind === "ephemeral_worker" || maxChars === 0) return selection;

  const experience = yield* ExperiencePortService;
  const faultMode = yield* ExperienceRetrievalPolicy;
  const allowedOwners: SourceOwner[] = [];
  if (caller.kind === "room_member") {
    if (current.source?.owner.kind === "room") {
      allowedOwners.push({ kind: "room", roomId: current.source.owner.roomId });
    }
  } else {
    allowedOwners.push({ kind: "bot_private", botId: caller.botId });
  }
  if (caller.projectId !== null) {
    allowedOwners.push({ kind: "project", projectId: caller.projectId });
  }
  const query: ExperienceQuery = {
    botId: caller.botId,
    conversationId: caller.conversationId,
    kind: experienceKinds[caller.kind],
    ...(caller.kind === "room_member" && current.source?.owner.kind === "room"
      ? { roomId: current.source.owner.roomId }
      : {}),
    ...(caller.projectId === null ? {} : { projectId: caller.projectId }),
    query: current.text,
    maxFragments,
    maxChars,
    ...(allowedOwners.length === 0 ? {} : { allowedOwners }),
    ...(current.source === undefined
      ? {}
      : { triggerSourceRefs: [sourceIdentity(current.source)] }),
  };
  const result = yield* Effect.result(experience.retrieve(query));
  if (Result.isFailure(result)) {
    if (faultMode === "reject") return { kind: "experience_retrieval_fault" } as const;
    yield* Effect.logWarning(
      "Experience retrieval failed; continuing without memory fragments",
      result.failure,
    );
    excluded.push({
      materialKey: "experience",
      category: "experience",
      reason: "experience_unavailable",
    });
    return selection;
  }
  if (result.success.kind === "disabled" || result.success.fragments.length === 0) return selection;

  const sql = yield* SqlClient.SqlClient;
  const rejectAuthorization = () => Effect.succeed({ kind: "authorization_fault" } as const);
  return yield* sql
    .withTransaction(
      selectExperienceFragments(
        input,
        result.success.fragments,
        dynamic,
        maxChars,
        authorization,
        excluded,
      ),
    )
    .pipe(
      Effect.catchTags({
        SqlError: rejectAuthorization,
        experience_authorization_fault: rejectAuthorization,
      }),
    );
});
