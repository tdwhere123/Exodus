import * as Schema from "effect/Schema";

import {
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "../protocol/identity/baseSchemas.ts";
import {
  defineCommandDescriptor,
  makeCommandEnvelopeSchema,
  strictCommandStruct,
} from "../protocol/command/primitives.ts";
import { BotProjectGrant } from "../protocol/identity/domain.ts";
import { BindingId, BotId, ConversationId, Revision } from "../protocol/identity/ids.ts";

export const GrantBotProjectCommand = "bot.project.grant";
export const RevokeBotProjectCommand = "bot.project.revoke";

export const BotProjectGrantPayload = strictCommandStruct({
  access: BotProjectGrant.fields.access,
  botId: BotId,
  projectId: ProjectId,
  reason: TrimmedNonEmptyString,
});
export type BotProjectGrantPayload = typeof BotProjectGrantPayload.Type;

export const AuthorizationCommandDescriptors = {
  [GrantBotProjectCommand]: defineCommandDescriptor({
    command: GrantBotProjectCommand,
    precondition: { expectedVersion: Schema.NullOr(Revision) },
    payload: BotProjectGrantPayload,
    result: BotProjectGrant,
  }),
  [RevokeBotProjectCommand]: defineCommandDescriptor({
    command: RevokeBotProjectCommand,
    precondition: { expectedVersion: Schema.NullOr(Revision) },
    payload: BotProjectGrantPayload,
    result: BotProjectGrant,
  }),
} as const;

export const AuthorizationCommand = Schema.Union([
  makeCommandEnvelopeSchema(AuthorizationCommandDescriptors[GrantBotProjectCommand]),
  makeCommandEnvelopeSchema(AuthorizationCommandDescriptors[RevokeBotProjectCommand]),
]);
export type AuthorizationCommand = typeof AuthorizationCommand.Type;

export const ExecutionCallerContext = Schema.Struct({
  bindingId: BindingId,
  conversationId: ConversationId,
  botId: BotId,
  kind: Schema.Literals(["bot_main", "room_member", "bot_fork", "ephemeral_worker"]),
  generation: PositiveInt,
  projectId: Schema.NullOr(ProjectId),
  threadId: ThreadId,
});
export type ExecutionCallerContext = typeof ExecutionCallerContext.Type;

export const ThreadOrProjectTarget = Schema.Union([
  Schema.Struct({ threadId: ThreadId, projectId: Schema.optionalKey(Schema.NullOr(ProjectId)) }),
  Schema.Struct({ projectId: ProjectId }),
]);
export type ThreadOrProjectTarget = typeof ThreadOrProjectTarget.Type;

export const AuthorizationSubject = Schema.Literals(["native", "exodus"]);
export type AuthorizationSubject = typeof AuthorizationSubject.Type;

export const AuthorizationDenyReason = Schema.Literals([
  "bot_not_active",
  "binding_invalidated",
  "project_grant_missing",
  "project_grant_revoked",
  "host_grant_missing",
  "host_grant_revoked",
  "source_scope_denied",
  "cross_conversation_denied",
  "worker_scope_denied",
  "fork_scope_denied",
  "room_membership_denied",
]);
export type AuthorizationDenyReason = typeof AuthorizationDenyReason.Type;

export const AuthorizationDecision = Schema.Union([
  Schema.Struct({
    decision: Schema.Literal("allow"),
    subject: AuthorizationSubject,
  }),
  Schema.Struct({
    decision: Schema.Literal("deny"),
    reason: AuthorizationDenyReason,
  }),
]);
export type AuthorizationDecision = typeof AuthorizationDecision.Type;
