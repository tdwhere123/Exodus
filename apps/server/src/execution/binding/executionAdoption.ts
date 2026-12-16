import type { RunId } from "@exodus/contracts/protocol/identity";
import type { ProviderAdapterV2SessionRuntime } from "../engine/policy/runtime/providerRuntimeTypes.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ActualExecutionAdoption,
  ExplicitPiModelSelection,
  type ExecutionSnapshot,
  type SkillId,
  type WorkspaceIdentity,
} from "@exodus/contracts/execution";
import { readExecutionSnapshot } from "./executionSnapshots.ts";
import { sameWorkspace } from "./executionStart.ts";

const FieldProvenance = Schema.Literals([
  "requested",
  "resolved",
  "host_enforced",
  "provider_observed",
  "unknown",
]);
const AdoptionEvidence = Schema.Struct({
  ...ActualExecutionAdoption.fields,
  provenance: Schema.optionalKey(
    Schema.Struct({
      instanceId: FieldProvenance,
      model: FieldProvenance,
      effort: FieldProvenance,
      workspaceIdentity: FieldProvenance,
      multiRootDegraded: FieldProvenance,
      toolPolicyRevision: FieldProvenance,
      skillIds: FieldProvenance,
    }),
  ),
  observationStatus: Schema.optionalKey(Schema.Literals(["observed", "unavailable", "failed"])),
});
const AdoptionJson = Schema.fromJsonString(AdoptionEvidence);
const encodeAdoption = Schema.encodeEffect(AdoptionJson);
const decodeAdoption = Schema.decodeUnknownEffect(AdoptionJson);
const decodeModel = Schema.decodeUnknownOption(ExplicitPiModelSelection);

type AdoptionObservation = Omit<typeof AdoptionEvidence.Type, "snapshotId" | "discrepancies">;

function compareAdoption(
  snapshot: ExecutionSnapshot,
  observed: AdoptionObservation,
  expectedSkillIds: readonly SkillId[],
) {
  const discrepancies: ActualExecutionAdoption["discrepancies"][number][] = [];
  const model = observed.modelSelection;
  if (model === null) {
    discrepancies.push("model_unobserved");
  } else if (
    model.instanceId !== snapshot.modelSelection.instanceId ||
    model.model !== snapshot.modelSelection.model ||
    model.effort !== snapshot.modelSelection.effort
  ) {
    discrepancies.push("model_mismatch");
  }
  if (observed.workspaceIdentity === null) {
    discrepancies.push("workspace_unobserved");
  } else if (!sameWorkspace(snapshot.workspaceIdentity, observed.workspaceIdentity)) {
    discrepancies.push("workspace_mismatch");
  }
  if (observed.multiRootDegraded === null) {
    discrepancies.push("workspace_resolution_unobserved");
  } else if (observed.multiRootDegraded) {
    discrepancies.push("multi_root_degraded");
  }
  if (observed.toolPolicyRevision === null) {
    discrepancies.push("tool_policy_unobserved");
  } else if (observed.toolPolicyRevision !== snapshot.toolPolicyRevision) {
    discrepancies.push("tool_policy_mismatch");
  }
  if (observed.skillIds === null) {
    discrepancies.push("skills_unobserved");
  } else {
    const expected = new Set(expectedSkillIds);
    const adopted = new Set(observed.skillIds);
    const allowed = new Set(snapshot.allowedSkillIds);
    if (
      (snapshot.allowedSkillIds.length > 0 && expected.size === 0) ||
      observed.unmappedSkills?.length ||
      expected.size !== observed.skillIds.length ||
      [...expected].some((id) => !adopted.has(id)) ||
      [...adopted].some((id) => !allowed.has(id))
    ) {
      discrepancies.push("skills_mismatch");
    }
  }
  return discrepancies;
}

export const recordExecutionAdoption = Effect.fn("ExodusExecutionAdoption.record")(function* (
  observed: AdoptionObservation,
  expectedSkillIds: readonly SkillId[],
) {
  const snapshot = yield* readExecutionSnapshot({ runId: observed.runId });
  if (snapshot === undefined) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const adoption = {
    ...observed,
    snapshotId: snapshot.snapshotId,
    discrepancies: compareAdoption(snapshot, observed, expectedSkillIds),
  };
  const json = yield* encodeAdoption(adoption);
  yield* sql`
    INSERT INTO exodus_execution_adoptions (run_id, adoption_json)
    VALUES (${adoption.runId}, ${json})
  `;
  return adoption;
});

export const recordProviderExecutionAdoption = Effect.fn("ExodusExecutionAdoption.observeProvider")(
  function* (input: {
    readonly runId: RunId;
    readonly session: Pick<ProviderAdapterV2SessionRuntime, "instanceId" | "observeExecution">;
    readonly hostToolPolicyRevision?: ExecutionSnapshot["toolPolicyRevision"];
    readonly workspaceIdentity: WorkspaceIdentity;
    readonly multiRootDegraded: boolean | null;
    readonly skills: ReadonlyArray<{
      readonly id: SkillId;
      readonly name: string;
      readonly path: string;
    }>;
  }) {
    const { session, skills } = input;
    const observation =
      session.observeExecution === undefined
        ? undefined
        : yield* Effect.result(session.observeExecution);
    const observed = observation?._tag === "Success" ? observation.success : undefined;
    const modelSelection =
      observed === undefined
        ? null
        : Option.getOrNull(
            decodeModel({
              instanceId: session.instanceId,
              model: observed.model,
              effort: observed.effort,
            }),
          );
    const remaining = new Set(skills);
    const unmappedSkills: NonNullable<AdoptionObservation["unmappedSkills"]>[number][] = [];
    for (const actual of observed?.skills ?? []) {
      const expected = [...remaining].find(
        (skill) => skill.path === actual.path && skill.name === actual.name,
      );
      if (expected === undefined) unmappedSkills.push(actual);
      else remaining.delete(expected);
    }
    // One grant may own multiple native skills. Adopt it only if every path was observed.
    const missing = new Set([...remaining].map((skill) => skill.id));
    const adoptedSkills = [...new Set(skills.map((skill) => skill.id))].filter(
      (id) => !missing.has(id),
    );
    const adoption = yield* recordExecutionAdoption(
      {
        runId: input.runId,
        observationStatus:
          observation === undefined
            ? "unavailable"
            : observed === undefined
              ? "failed"
              : "observed",
        provenance: {
          instanceId: "resolved",
          effort: modelSelection === null ? "unknown" : "provider_observed",
          model: modelSelection === null ? "unknown" : "provider_observed",
          workspaceIdentity: "host_enforced",
          multiRootDegraded: input.multiRootDegraded === null ? "unknown" : "resolved",
          toolPolicyRevision:
            observed?.toolPolicyRevision !== undefined
              ? "provider_observed"
              : input.hostToolPolicyRevision !== undefined
                ? "host_enforced"
                : "unknown",
          skillIds: observed === undefined ? "unknown" : "provider_observed",
        },
        observedAt: DateTime.formatIso(yield* DateTime.now),
        modelSelection,
        workspaceIdentity: input.workspaceIdentity,
        multiRootDegraded: input.multiRootDegraded,
        toolPolicyRevision: observed?.toolPolicyRevision ?? input.hostToolPolicyRevision ?? null,
        skillIds: observed === undefined ? null : adoptedSkills,
        ...(unmappedSkills.length === 0 ? {} : { unmappedSkills }),
      },
      skills.map(({ id }) => id),
    );
    return {
      adopted:
        adoption?.discrepancies.every((reason) => reason === "tool_policy_unobserved") === true,
      executionLocation: observed?.executionLocation,
    };
  },
);

export const listExecutionAdoptions = Effect.fn("ExodusExecutionAdoption.list")(function* (
  runId: RunId,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ adoption_json: string }>`
    SELECT adoption_json FROM exodus_execution_adoptions
    WHERE run_id = ${runId} ORDER BY observation_id
  `;
  return yield* Effect.forEach(rows, (row) => decodeAdoption(row.adoption_json));
});
