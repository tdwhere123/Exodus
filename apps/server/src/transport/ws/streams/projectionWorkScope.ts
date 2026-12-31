import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  hasWorkForBotInTx,
  isHotWorkGroupInTx,
  isWorkVisibleInTx,
} from "../../../work/item/history/workHotProjection.ts";
import type {
  DomainProjectionChange,
  DomainProjectionSnapshot,
} from "@exodus/contracts/protocol/projection";
import type { WorkItemId } from "@exodus/contracts/protocol/identity";

// A connection may only send a partial Work update when the complete parent
// group is already known from its own snapshot or preceding ordered events.
// Resume has no such proof; it falls back to the existing snapshot barrier.
export function createProjectionWorkScope() {
  const items = new Set<WorkItemId>();
  const attempts = new Map<string, WorkItemId>();
  const deliveries = new Map<string, WorkItemId>();
  let seeded = false;
  return {
    seed(page: DomainProjectionSnapshot, last: boolean) {
      for (const item of page.workItems ?? []) items.add(item.workItemId);
      for (const attempt of page.workAttempts ?? [])
        attempts.set(attempt.attemptId, attempt.workItemId);
      for (const delivery of page.workDeliveries ?? [])
        deliveries.set(delivery.deliveryId, delivery.workItemId);
      if (last) seeded = true;
    },
    // Return undefined only when the change needs no Work metadata check.
    // Null is an unproven membership and must not advance the journal cursor.
    accept(change: DomainProjectionChange): WorkItemId | null | undefined {
      if (change.kind === "invalidate") return undefined;
      if (change.kind === "remove") {
        const key = change.key;
        switch (key.entity) {
          case "work_item":
            return seeded && items.has(key.workItemId) ? key.workItemId : null;
          case "work_attempt":
            return seeded ? (attempts.get(key.attemptId) ?? null) : null;
          case "work_delivery":
            return seeded ? (deliveries.get(key.deliveryId) ?? null) : null;
          default:
            return undefined;
        }
      }
      const entity = change.entity;
      switch (entity.entity) {
        case "work_item": {
          const work = entity.value;
          if (!seeded) return null;
          if (
            !items.has(work.workItemId) &&
            work.version === 1 &&
            work.status !== "completed" &&
            work.status !== "cancelled"
          )
            items.add(work.workItemId);
          return items.has(work.workItemId) ? work.workItemId : null;
        }
        case "work_attempt":
          if (!seeded || !items.has(entity.value.workItemId)) return null;
          attempts.set(entity.value.attemptId, entity.value.workItemId);
          return entity.value.workItemId;
        case "work_delivery":
          if (!seeded || !items.has(entity.value.workItemId)) return null;
          deliveries.set(entity.value.deliveryId, entity.value.workItemId);
          return entity.value.workItemId;
        case "project_grant_request":
          if (entity.value.status !== "pending" || !entity.value.workItemId) return undefined;
          return seeded && items.has(entity.value.workItemId) ? entity.value.workItemId : null;
        default:
          return undefined;
      }
    },
  };
}

export const needsWorkSnapshotInTx = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  scope: ReturnType<typeof createProjectionWorkScope>,
  change: DomainProjectionChange,
) {
  // A deletion barrier closes the whole user-visible Work scope even if no
  // Work event follows (already-settled items remain in durable history).
  const deletingBotId =
    change.kind === "remove" && change.key.entity === "bot"
      ? change.key.botId
      : change.kind === "upsert" &&
          change.entity.entity === "bot" &&
          (change.entity.value.lifecycle === "deleting" ||
            change.entity.value.lifecycle === "deleted" ||
            change.entity.value.deletionBarrierAt != null)
        ? change.entity.value.botId
        : undefined;
  if (
    deletingBotId !== undefined &&
    (yield* hasWorkForBotInTx(sql, deletingBotId))[0]?.present === 1
  )
    return true;
  const work = scope.accept(change);
  if (work === null) return true;
  if (work === undefined) return false;
  if ((yield* isWorkVisibleInTx(sql, work))[0]?.visible !== 1) return true;
  const terminalOrViewed =
    change.kind === "remove" ||
    (change.kind === "upsert" &&
      ((change.entity.entity === "work_item" &&
        (change.entity.value.status === "completed" ||
          change.entity.value.status === "cancelled")) ||
        (change.entity.entity === "work_delivery" && change.entity.value.userViewedAt !== null)));
  return terminalOrViewed && (yield* isHotWorkGroupInTx(sql, work))[0]?.hot !== 1;
});
