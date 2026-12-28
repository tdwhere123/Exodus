import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "../../protocol/identity/baseSchemas.ts";
import { BotProjectGrant } from "../../protocol/identity/domain.ts";
import { BindingId, EntityVersion, ProjectGrantRequestId } from "../../protocol/identity/ids.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../../protocol/command/primitives.ts";
import { WorkItem } from "../../work/item/work.ts";
import { ProjectGrantRequest } from "./projectGrantRequest.ts";

export const ApproveProjectGrantRequestCommand = "access.approveProjectGrantRequest";
export const RejectProjectGrantRequestCommand = "access.rejectProjectGrantRequest";

export const ProjectGrantRequestUserCommands = [
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
] as const;

export const ApproveProjectGrantRequestPayload = strictCommandStruct({
  once: Schema.optionalKey(Schema.Literal(true)),
  access: BotProjectGrant.fields.access,
  requestId: ProjectGrantRequestId,
  expectedVersion: EntityVersion,
});
export type ApproveProjectGrantRequestPayload = typeof ApproveProjectGrantRequestPayload.Type;

export const ApproveProjectGrantRequestResult = Schema.Struct({
  request: ProjectGrantRequest,
  grant: BotProjectGrant,
  resumedWorkItem: Schema.NullOr(WorkItem),
  resumedSegmentBindingId: Schema.NullOr(BindingId),
});
export type ApproveProjectGrantRequestResult = typeof ApproveProjectGrantRequestResult.Type;

export const RejectProjectGrantRequestPayload = strictCommandStruct({
  requestId: ProjectGrantRequestId,
  expectedVersion: EntityVersion,
  reason: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
});
export type RejectProjectGrantRequestPayload = typeof RejectProjectGrantRequestPayload.Type;

export const RejectProjectGrantRequestResult = Schema.Struct({
  request: ProjectGrantRequest,
  rejectedWorkItem: Schema.NullOr(WorkItem),
});
export type RejectProjectGrantRequestResult = typeof RejectProjectGrantRequestResult.Type;

export const ProjectGrantRequestCommandDescriptors = {
  [ApproveProjectGrantRequestCommand]: defineCommandDescriptor({
    command: ApproveProjectGrantRequestCommand,
    precondition: {},
    payload: ApproveProjectGrantRequestPayload,
    result: ApproveProjectGrantRequestResult,
  }),
  [RejectProjectGrantRequestCommand]: defineCommandDescriptor({
    command: RejectProjectGrantRequestCommand,
    precondition: {},
    payload: RejectProjectGrantRequestPayload,
    result: RejectProjectGrantRequestResult,
  }),
} as const;

export const ProjectGrantRequestCommand = Schema.Union([
  makeCommandEnvelopeSchema(
    ProjectGrantRequestCommandDescriptors[ApproveProjectGrantRequestCommand],
  ),
  makeCommandEnvelopeSchema(
    ProjectGrantRequestCommandDescriptors[RejectProjectGrantRequestCommand],
  ),
]);
export type ProjectGrantRequestCommand = typeof ProjectGrantRequestCommand.Type;
