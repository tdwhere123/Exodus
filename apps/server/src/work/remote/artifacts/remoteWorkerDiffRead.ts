import type {
  BindingId,
  BotId,
  ProjectId,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { hostGrantAllows } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { readWorkAttemptInTx, readWorkItemInTx } from "../../item/workReads.ts";
import { environmentIsRegistered, readGrants } from "../remoteWorkerAuthorization.ts";
import { remoteDiffRef } from "./remoteWorkerDiff.ts";
import { RemoteWorkerPeer } from "../remoteWorkerDriver.ts";

type Reader =
  | VerifiedHumanPrincipal
  | {
      readonly kind: "bot";
      readonly botId: BotId;
      readonly bindingId: BindingId;
      readonly environmentId: string;
      readonly projectId: ProjectId | null;
    };

const resolveDiff = Effect.fn("RemoteWorker.resolveDiff")(function* (
  attemptId: WorkAttemptId,
  reader: Reader,
) {
  const attempt = yield* readWorkAttemptInTx(attemptId);
  const run = attempt?.remoteRun;
  if (
    !attempt ||
    attempt.phase !== "result_committed" ||
    attempt.isArchivedLateResult ||
    !run?.diffArtifact ||
    !run.diffRef ||
    !run.runId ||
    run.runId !== attempt.runId ||
    !run.remoteProjectId ||
    run.remoteProjectId !== attempt.remoteProjectId ||
    run.environmentId !== attempt.targetEnvironmentId
  )
    return null;
  const work = yield* readWorkItemInTx(attempt.workItemId);
  if (
    !work ||
    work.currentAttemptId !== attemptId ||
    work.status === "cancelled" ||
    work.status === "rejected"
  )
    return null;
  const { responsibleBotId: botId } = work;
  const { environmentId, remoteProjectId: projectId, diffRef, runId, diffArtifact } = run;
  if (
    reader.kind === "bot"
      ? reader.botId !== botId ||
        reader.bindingId !== work.origin.bindingId ||
        reader.environmentId !== environmentId ||
        reader.projectId !== projectId
      : !isVerifiedHumanPrincipal(reader)
  )
    return null;
  if (!(yield* environmentIsRegistered(environmentId))) return null;
  const sql = yield* SqlClient.SqlClient;
  const [binding] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings
    WHERE binding_id = ${attempt.bindingId} AND bot_id = ${botId}
      AND environment_id = ${environmentId} AND project_id = ${projectId}
      AND kind = 'ephemeral_worker' AND status = 'valid'
  `;
  if (!binding) return null;
  const grants = yield* readGrants(botId);
  const allowed = grants.some(
    (grant) =>
      hostGrantAllows([grant], botId, environmentId, projectId, "read") &&
      diffArtifact.grants.some(
        (frozen) => grant.projectId === frozen.projectId && grant.revision === frozen.revision,
      ),
  );
  return allowed ? { environmentId, projectId, runId, diffRef } : null;
});

export const readRemoteWorkerDiff = Effect.fn("RemoteWorker.readDiff")(function* (
  attemptId: WorkAttemptId,
  reader: Reader,
) {
  const sql = yield* SqlClient.SqlClient;
  const authorize = sql.withTransaction(resolveDiff(attemptId, reader));
  const target = yield* authorize;
  if (!target) return { status: "denied" } as const;
  const peer = yield* RemoteWorkerPeer;
  const response = yield* peer
    .inspect(target.environmentId, {
      kind: "diff",
      projectId: target.projectId,
      path: target.diffRef,
      port: null,
    })
    .pipe(Effect.result);
  if (response._tag === "Failure") {
    return response.failure === "denied"
      ? ({ status: "denied" } as const)
      : ({ status: "unavailable" } as const);
  }
  // Do not hold SQLite across the peer call. Revocation during the read wins.
  if ((yield* authorize)?.diffRef !== target.diffRef) return { status: "denied" } as const;
  if (remoteDiffRef(target.runId, response.success.text) !== target.diffRef)
    return { status: "unavailable" } as const;
  return { status: "ready", text: response.success.text } as const;
});
