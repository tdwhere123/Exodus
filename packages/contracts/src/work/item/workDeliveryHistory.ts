import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "../../protocol/identity/baseSchemas.ts";
import { BotId, ConversationId, DeliveryId, WorkItemId } from "../../protocol/identity/ids.ts";
import { strictStruct } from "../../protocol/strictStruct.ts";

export const WORK_DELIVERY_HISTORY_PAGE_LIMIT = 50;
export const WorkDeliveryHistoryCursor = Schema.String.check(
  Schema.isBetweenLength(1, 2048),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
).pipe(Schema.brand("ExodusWorkDeliveryHistoryCursor"));
export type WorkDeliveryHistoryCursor = typeof WorkDeliveryHistoryCursor.Type;

export const WorkDeliveryHistoryRequest = strictStruct({
  botId: Schema.optionalKey(BotId),
  projectId: Schema.optionalKey(ProjectId),
  limit: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: WORK_DELIVERY_HISTORY_PAGE_LIMIT }),
  ),
  cursor: Schema.optionalKey(WorkDeliveryHistoryCursor),
});
export type WorkDeliveryHistoryRequest = typeof WorkDeliveryHistoryRequest.Type;

/** One historical activity receipt, not an attempt or source-content grant. */
export const WorkDeliveryHistoryRow = strictStruct({
  deliveryId: DeliveryId,
  workItemId: WorkItemId,
  responsibleBotId: BotId,
  projectId: Schema.NullOr(ProjectId),
  originConversationId: Schema.NullOr(ConversationId),
  targetConversationId: Schema.NullOr(ConversationId),
  title: TrimmedNonEmptyString,
  goal: TrimmedNonEmptyString,
  kind: Schema.Literals(["result_published", "archived_late_result", "cancelled_notice"]),
  publishedAt: IsoDateTime,
});
export type WorkDeliveryHistoryRow = typeof WorkDeliveryHistoryRow.Type;

export const WorkDeliveryHistoryResponse = Schema.Union([
  strictStruct({
    kind: Schema.Literal("page"),
    items: Schema.Array(WorkDeliveryHistoryRow).check(
      Schema.isMaxLength(WORK_DELIVERY_HISTORY_PAGE_LIMIT),
    ),
    nextCursor: Schema.NullOr(WorkDeliveryHistoryCursor),
    asOfSequence: NonNegativeInt,
  }),
  strictStruct({ kind: Schema.Literals(["denied", "stale_cursor", "invalid_cursor"]) }),
]);
export type WorkDeliveryHistoryResponse = typeof WorkDeliveryHistoryResponse.Type;
