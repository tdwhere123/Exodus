import * as Schema from "effect/Schema";

import { ProjectId, RunId, TrimmedNonEmptyString } from "../identity/baseSchemas.ts";
import { BindingId, BotId, ConversationId, MessageId, WorkAttemptId, WorkItemId } from "./ids.ts";
import { SourceOwner, SourceRevisionRef } from "./sources.ts";

const workItemFields = {
  workItemId: WorkItemId,
  goal: TrimmedNonEmptyString,
  completionCondition: TrimmedNonEmptyString,
  origin: Schema.Struct({
    conversationId: ConversationId,
    bindingId: BindingId,
    // A task explicitly handed off from an idle conversation may lack an origin message.
    messageId: Schema.NullOr(MessageId),
    initiator: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("user") }),
      Schema.Struct({ kind: Schema.Literal("bot"), botId: BotId }),
    ]),
    audience: SourceOwner,
  }),
  responsibleBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  currentAttemptId: Schema.NullOr(WorkAttemptId),
  result: Schema.NullOr(SourceRevisionRef),
  artifacts: Schema.Array(SourceRevisionRef),
};

export const WorkItem = Schema.Union([
  Schema.Struct({
    ...workItemFields,
    status: Schema.Literals(["open", "running", "completed", "cancelled"]),
  }),
  Schema.Struct({
    ...workItemFields,
    status: Schema.Literal("waiting"),
    waitingReason: Schema.Literals(["failed", "user_decision", "unknown_outcome"]),
  }),
]);
export type WorkItem = typeof WorkItem.Type;

export const WorkAttempt = Schema.Struct({
  attemptId: WorkAttemptId,
  workItemId: WorkItemId,
  bindingId: BindingId,
  // The native Run owns execution state and terminal outcome. Null means no Run was confirmed.
  runId: Schema.NullOr(RunId),
  phase: Schema.Literals(["accepted", "dispatch_unknown", "result_pending", "result_committed"]),
});
export type WorkAttempt = typeof WorkAttempt.Type;
