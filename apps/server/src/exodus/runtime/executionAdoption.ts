import type { RunId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  ActualExecutionAdoption,
  type ExecutionSnapshot,
} from "../../../../../packages/contracts/src/exodus/execution.ts";
import { readExecutionSnapshot } from "./executionSnapshots.ts";
import { sameWorkspace } from "./executionStart.ts";

const AdoptionJson = Schema.fromJsonString(ActualExecutionAdoption);
const encodeAdoption = Schema.encodeEffect(AdoptionJson);
const decodeAdoption = Schema.decodeUnknownEffect(AdoptionJson);

type AdoptionObservation = Omit<ActualExecutionAdoption, "snapshotId" | "discrepancies">;

function compareAdoption(snapshot: ExecutionSnapshot, observed: AdoptionObservation) {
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
    const expected = new Set(snapshot.allowedSkillIds);
    const adopted = new Set(observed.skillIds);
    if (expected.size !== adopted.size || [...adopted].some((id) => !expected.has(id))) {
      discrepancies.push("skills_mismatch");
    }
  }
  return discrepancies;
}

export const recordExecutionAdoption = Effect.fn("ExodusExecutionAdoption.record")(function* (
  observed: AdoptionObservation,
) {
  const snapshot = yield* readExecutionSnapshot({ runId: observed.runId });
  if (snapshot === undefined) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const adoption = {
    ...observed,
    snapshotId: snapshot.snapshotId,
    discrepancies: compareAdoption(snapshot, observed),
  };
  const json = yield* encodeAdoption(adoption);
  yield* sql`
    INSERT INTO exodus_execution_adoptions (run_id, adoption_json)
    VALUES (${adoption.runId}, ${json})
  `;
  return adoption;
});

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
