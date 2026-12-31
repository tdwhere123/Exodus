import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

/** Native-created records use a fixed UTC millisecond ISO timestamp and lowercase UUID.
 *  For these keys the SQLite byte order is the existing localeCompare order. Older or
 *  explicitly supplied keys must take the original comparator's metadata-only path.
 */
export const canonicalWorkOrderKey = (
  sql: SqlClient.SqlClient,
  id: Fragment,
  time: Fragment,
) => sql`
  COALESCE(length(${time}) = 24 AND strftime('%Y-%m-%dT%H:%M:%fZ', ${time}) = ${time}, 0)
  AND length(${id}) = 36 AND substr(${id},9,1) = '-' AND substr(${id},14,1) = '-'
  AND substr(${id},19,1) = '-' AND substr(${id},24,1) = '-'
  AND length(replace(${id}, '-', '')) = 32
  AND replace(${id}, '-', '') NOT GLOB '*[^0-9a-f]*'
`;

export type WorkOrderKey = {
  readonly workItemId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export const compareWorkCreated = (left: WorkOrderKey, right: WorkOrderKey) =>
  left.createdAt.localeCompare(right.createdAt) || left.workItemId.localeCompare(right.workItemId);

// The compact widget sorts the existing created-order list by update time, stably.
export const compareWorkUpdated = (left: WorkOrderKey, right: WorkOrderKey) =>
  right.updatedAt.localeCompare(left.updatedAt) || compareWorkCreated(left, right);

// The companion initially used Date.parse and a stable created-order tie.
export const compareWorkUpdatedTime = (left: WorkOrderKey, right: WorkOrderKey) =>
  Date.parse(right.updatedAt) - Date.parse(left.updatedAt);

export type DeliveryOrderKey = {
  readonly deliveryId: string;
  readonly publishedAt: string;
  readonly attemptId: string;
  readonly kind: string;
};

export const compareLatestDelivery =
  (currentAttemptId: string | null) => (left: DeliveryOrderKey, right: DeliveryOrderKey) => {
    const rank = (entry: DeliveryOrderKey) =>
      entry.kind === "archived_late_result" ? 2 : entry.attemptId === currentAttemptId ? 0 : 1;
    return (
      rank(left) - rank(right) ||
      right.publishedAt.localeCompare(left.publishedAt) ||
      right.deliveryId.localeCompare(left.deliveryId)
    );
  };
