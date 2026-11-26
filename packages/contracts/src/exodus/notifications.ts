import * as Schema from "effect/Schema";

import { ProjectId, ThreadId } from "../identity/baseSchemas.ts";
import { AuthorizationDenyReason, ExecutionCallerContext } from "./authorization.ts";
import { BindingId, BotId, ConversationId, RoomId, SourceId, WorkItemId } from "./ids.ts";

export const DeepLinkTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("conversation"), conversationId: ConversationId }),
  Schema.Struct({ kind: Schema.Literal("room"), roomId: RoomId }),
  Schema.Struct({ kind: Schema.Literal("workItem"), workItemId: WorkItemId }),
  Schema.Struct({ kind: Schema.Literal("source"), sourceId: SourceId }),
]);
export type DeepLinkTarget = typeof DeepLinkTarget.Type;

export const DeepLinkRoute = Schema.Struct({
  conversationId: Schema.optionalKey(ConversationId),
  threadId: Schema.optionalKey(ThreadId),
  roomId: Schema.optionalKey(RoomId),
  workItemId: Schema.optionalKey(WorkItemId),
  sourceId: Schema.optionalKey(SourceId),
  botId: Schema.optionalKey(BotId),
  bindingId: Schema.optionalKey(BindingId),
  projectId: Schema.optionalKey(Schema.NullOr(ProjectId)),
});
export type DeepLinkRoute = typeof DeepLinkRoute.Type;

export const DeepLinkResolution = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("allowed"),
    route: DeepLinkRoute,
  }),
  Schema.Struct({
    status: Schema.Literal("denied"),
    reason: Schema.Union([AuthorizationDenyReason, Schema.Literal("not_found")]),
  }),
]);
export type DeepLinkResolution = typeof DeepLinkResolution.Type;

export const MilestoneDeepLinkOpenRequest = Schema.Struct({
  target: DeepLinkTarget,
  caller: ExecutionCallerContext,
});
export type MilestoneDeepLinkOpenRequest = typeof MilestoneDeepLinkOpenRequest.Type;
