import { verifyWorkerExplicitSources } from "../result/workResultPublication.ts";
import { hasActiveProjectGrantInTx } from "../../access/project-grants/ProjectGrants.ts";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  createProjectGrantRequestInTx,
  type FrozenWorkerDispatchActor,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { requireActiveBot } from "../../protocol/command/CommandPreconditions.ts";
import {
  WorkBotParticipant,
  readWorkerOrigin,
  requireWorkflowAncestorBotsInTx,
  resolveOriginWorkOrigin,
  resolveParent,
  revalidateWorkerTarget,
  verifyWorkflowStepRunningInTx,
  workerGrantChanged,
} from "../attempt/workAdmission.ts";
import { resolveWorkerAudience } from "./workInitialRecords.ts";
import { requireActiveNonScratchProject } from "../attempt/workerWorkspacePreparation.ts";
import { createWaitingWorkItemForProjectGrantInTx } from "./workStore.ts";
import { claimMatterWorkInTx, prepareClaimMatterWork } from "../matter/matterWork.ts";

const invalidated = { _tag: "target_invalidated" } as const;

export const preparePendingGrantWorkerPreflight = Effect.fn(
  "WorkService.preparePendingGrantPreflight",
)(function* (payload: StartWorkerPayload, actor: FrozenWorkerDispatchActor) {
  if (payload.projectId === null) return yield* Effect.fail(invalidated);
  const origin =
    payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
  const parent = yield* resolveParent(origin, actor, payload.parentRunId, false);
  yield* verifyWorkerExplicitSources(resolveWorkerAudience(origin, payload), payload);
  const botParticipant = yield* WorkBotParticipant;
  const bot = yield* botParticipant.readBotById(
    yield* SqlClient.SqlClient,
    payload.responsibleBotId,
  );
  if (bot?.lifecycle !== "active") return yield* Effect.fail(invalidated);
  const project = yield* requireActiveNonScratchProject(payload.projectId);
  const matterWork = yield* prepareClaimMatterWork(actor);
  return {
    origin,
    parent,
    botVersion: bot.version,
    projectId: payload.projectId,
    projectRoot: project.workspaceRoot as string | null,
    matterWork,
  };
});

export type PendingGrantWorkerPreflight = Effect.Success<
  ReturnType<typeof preparePendingGrantWorkerPreflight>
>;

export const admitPendingGrantWorkerInTx = Effect.fn("WorkService.admitPendingGrant")(function* (
  payload: StartWorkerPayload,
  actor: FrozenWorkerDispatchActor,
  preflight: PendingGrantWorkerPreflight,
) {
  if (payload.projectId === null) return yield* Effect.fail(invalidated);
  const origin =
    payload.origin.conversationId === null ? null : yield* readWorkerOrigin(payload.origin, actor);
  yield* requireActiveBot(payload.responsibleBotId, preflight.botVersion);
  yield* requireWorkflowAncestorBotsInTx(actor, payload.projectId);
  const parent = yield* resolveParent(origin, actor, preflight.parent?.runId ?? null, false);
  if (yield* hasActiveProjectGrantInTx(payload.responsibleBotId, payload.projectId)) {
    return yield* Effect.die(workerGrantChanged);
  }
  yield* verifyWorkflowStepRunningInTx(actor);
  yield* revalidateWorkerTarget(
    { projectId: preflight.projectId, projectRoot: preflight.projectRoot },
    origin?.threadId,
    payload.origin.messageId,
  );
  const resolvedAudience = resolveWorkerAudience(origin, payload);
  yield* verifyWorkerExplicitSources(resolvedAudience, payload);
  const resolvedOrigin = yield* resolveOriginWorkOrigin(
    payload,
    actor,
    origin,
    parent?.messageId,
    resolvedAudience,
  );
  const created = yield* createWaitingWorkItemForProjectGrantInTx({
    goal: payload.goal,
    completionCondition: payload.completionCondition,
    title: payload.title ?? null,
    origin: resolvedOrigin,
    responsibleBotId: payload.responsibleBotId,
    projectId: payload.projectId,
    ...(payload.causalRootId !== undefined ? { causalRootId: payload.causalRootId } : {}),
    ...(payload.causalDepth !== undefined ? { causalDepth: payload.causalDepth } : {}),
  });
  if (actor.kind === "bot")
    yield* claimMatterWorkInTx(actor, created.workItem, preflight.matterWork);
  const grantRequest = yield* createProjectGrantRequestInTx({
    targetKind: "worker_dispatch",
    botId: payload.responsibleBotId,
    projectId: payload.projectId,
    conversationId: resolvedOrigin.conversationId,
    workItemId: created.workItem.workItemId,
    pendingPayload: { kind: "worker_dispatch", payload, actor },
  });
  return {
    value: {
      kind: "project_grant_pending" as const,
      request: grantRequest.request,
      workItem: created.workItem,
    },
    changes: [...created.changes, ...grantRequest.changes],
    effects: [] as const,
  };
});
