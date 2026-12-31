import * as Schema from "effect/Schema";
import { NonNegativeInt } from "../../protocol/identity/baseSchemas.ts";
import { BotId } from "../../protocol/identity/ids.ts";
import { BackgroundWorkFilter } from "../../protocol/resource-ref/notifications.ts";
import { strictStruct } from "../../protocol/strictStruct.ts";
import { WorkDetailFound } from "./work.ts";

export const WORK_HISTORY_PAGE_LIMIT = 50;

export const WorkHistoryCursor = Schema.String.check(
  Schema.isBetweenLength(1, 2048),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
).pipe(Schema.brand("ExodusWorkHistoryCursor"));
export type WorkHistoryCursor = typeof WorkHistoryCursor.Type;

/** Metadata only: the completed/cancelled list; unresolved work stays in live state. */
export const WorkHistoryRequest = strictStruct({
  filter: Schema.optionalKey(BackgroundWorkFilter),
  dispatcher: Schema.Literals(["all", "bot", "automation"]),
  responsibleBotId: Schema.optionalKey(BotId),
  order: Schema.Literals(["created_asc", "updated_desc", "updated_time_desc"]),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WORK_HISTORY_PAGE_LIMIT })),
  cursor: Schema.optionalKey(WorkHistoryCursor),
});
export type WorkHistoryRequest = typeof WorkHistoryRequest.Type;

export const WorkHistoryResponse = Schema.Union([
  strictStruct({
    kind: Schema.Literal("page"),
    items: Schema.Array(WorkDetailFound).check(Schema.isMaxLength(WORK_HISTORY_PAGE_LIMIT)),
    nextCursor: Schema.NullOr(WorkHistoryCursor),
    // Whole authorized list, all-status filter, and completed/cancelled filter respectively.
    totalCount: NonNegativeInt,
    filteredCount: NonNegativeInt,
    completedCount: NonNegativeInt,
    responsibleBotIds: Schema.Array(BotId),
    asOfSequence: NonNegativeInt,
  }),
  strictStruct({ kind: Schema.Literals(["denied", "stale_cursor", "invalid_cursor"]) }),
]);
export type WorkHistoryResponse = typeof WorkHistoryResponse.Type;
