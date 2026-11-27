import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import {
  BotId,
  ConversationId,
  EntityVersion,
  ProjectGrantRequestId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";

export const ProjectGrantRequestTargetKind = Schema.Literals([
  "worker_dispatch",
  "main_project_switch",
]);
export type ProjectGrantRequestTargetKind = typeof ProjectGrantRequestTargetKind.Type;

export const ProjectGrantRequestStatus = Schema.Literals([
  "pending",
  "approved",
  "rejected",
  "cancelled",
]);
export type ProjectGrantRequestStatus = typeof ProjectGrantRequestStatus.Type;

export const ProjectGrantRequest = Schema.Struct({
  requestId: ProjectGrantRequestId,
  targetKind: ProjectGrantRequestTargetKind,
  botId: BotId,
  projectId: ProjectId,
  conversationId: Schema.NullOr(ConversationId),
  workItemId: Schema.NullOr(WorkItemId),
  status: ProjectGrantRequestStatus,
  reason: Schema.NullOr(TrimmedNonEmptyString),
  decidedAt: Schema.NullOr(IsoDateTime),
  version: EntityVersion,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).check(
  Schema.makeFilter(
    (request) =>
      (request.targetKind === "worker_dispatch") === (request.workItemId !== null) &&
      (request.status === "pending") === (request.decidedAt === null),
    { expected: "paired worker dispatch workItemId and pending decidedAt invariants" },
  ),
);
export type ProjectGrantRequest = typeof ProjectGrantRequest.Type;
