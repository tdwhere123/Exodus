import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  RunId,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { BotProjectGrant } from "../../protocol/identity/domain.ts";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectGrantRequestId,
  WorkItemId,
} from "../../protocol/identity/ids.ts";

export const ProjectGrantRequestTargetKind = Schema.Literals([
  "worker_dispatch",
  "main_project_switch",
  "project_access",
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
  projectId: Schema.NullOr(ProjectId),
  approvalScope: Schema.optionalKey(Schema.NullOr(Schema.Literal("project"))),
  operation: Schema.optionalKey(Schema.NullOr(Schema.String)),
  operationOrigin: Schema.optionalKey(Schema.Struct({ bindingId: BindingId, runId: RunId })),
  requestedWorkspaceRoot: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  requestedAccess: Schema.optionalKey(Schema.NullOr(BotProjectGrant.fields.access)),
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
      (request.operationOrigin === undefined || request.targetKind === "project_access") &&
      (request.status === "pending") === (request.decidedAt === null) &&
      (request.projectId !== null ||
        (request.targetKind === "project_access" &&
          request.requestedWorkspaceRoot !== null &&
          request.requestedWorkspaceRoot !== undefined)),
    {
      expected:
        "worker dispatch workItemId, project access operation origin, pending decidedAt, and project identity invariants",
    },
  ),
);
export type ProjectGrantRequest = typeof ProjectGrantRequest.Type;
