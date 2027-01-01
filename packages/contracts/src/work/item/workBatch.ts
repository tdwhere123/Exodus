import * as Schema from "effect/Schema";
import { BindingId, ConversationId, WorkItemId } from "../../protocol/identity/ids.ts";
import { NonNegativeInt, ProjectId, ThreadId } from "../../protocol/identity/baseSchemas.ts";
import { strictStruct } from "../../protocol/strictStruct.ts";
import { WorkDetailFound } from "./work.ts";

export const WORK_BATCH_LIMIT = 50;

/** Timeline anchors identify precisely the rows required by one conversation surface.
 *  A larger group is read in bounded batches under the first response's revision.
 */
export const TimelineWorkBatchRequest = strictStruct({
  conversationId: ConversationId,
  bindingId: Schema.optionalKey(BindingId),
  workItemIds: Schema.Array(WorkItemId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(WORK_BATCH_LIMIT),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length, { expected: "distinct Work IDs" }),
  ),
  asOfSequence: Schema.optionalKey(NonNegativeInt),
});
export type TimelineWorkBatchRequest = typeof TimelineWorkBatchRequest.Type;

/** Current Host metadata for exact project threads underlying present Git worktrees. */
export const ProjectWorkBatchRequest = strictStruct({
  projectId: ProjectId,
  childThreadIds: Schema.Array(ThreadId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(WORK_BATCH_LIMIT),
    Schema.makeFilter((ids) => new Set(ids).size === ids.length, {
      expected: "distinct thread IDs",
    }),
  ),
  asOfSequence: Schema.optionalKey(NonNegativeInt),
});
export type ProjectWorkBatchRequest = typeof ProjectWorkBatchRequest.Type;

export const WorkBatchRequest = Schema.Union([TimelineWorkBatchRequest, ProjectWorkBatchRequest]);
export type WorkBatchRequest = typeof WorkBatchRequest.Type;

export const WorkBatchResponse = Schema.Union([
  strictStruct({
    kind: Schema.Literal("rows"),
    items: Schema.Array(WorkDetailFound).check(Schema.isMaxLength(WORK_BATCH_LIMIT)),
    asOfSequence: NonNegativeInt,
  }),
  strictStruct({
    kind: Schema.Literal("worktree_rows"),
    items: Schema.Array(WorkDetailFound).check(Schema.isMaxLength(WORK_BATCH_LIMIT)),
    // A positive metadata classification only; omissions are unknown, not non-Workers.
    nonWorkerThreadIds: Schema.Array(ThreadId).check(
      Schema.isMaxLength(WORK_BATCH_LIMIT),
      Schema.makeFilter((ids) => new Set(ids).size === ids.length, {
        expected: "distinct non-Worker thread IDs",
      }),
    ),
    asOfSequence: NonNegativeInt,
  }),
  strictStruct({ kind: Schema.Literals(["denied", "stale"]) }),
]);
export type WorkBatchResponse = typeof WorkBatchResponse.Type;
