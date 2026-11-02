/**
 * Minimal view-bridge event contract (card-defined; not in master design field list).
 * SSE is transport only — background outbox/workers do not require subscribers.
 */

export type ViewEntityKind = "room" | "message" | "work_item" | "approval" | "outbox" | "runtime";

export type ViewEvent = {
  /** Monotonic per runtime instance; clients resume with Last-Event-ID / cursor. */
  readonly seq: number;
  readonly runtimeInstanceId: string;
  readonly at: string;
  readonly kind: ViewEntityKind;
  readonly entityId: string;
  readonly revision: number;
  /** Durable facts only — never encode optimistic "approved" / "succeeded" without store commit. */
  readonly type:
    | "snapshot"
    | "upsert"
    | "message.appended"
    | "outbox.updated"
    | "approval.updated"
    | "work_item.updated"
    | "gap";
  readonly payload: unknown;
};

export type ViewSnapshot = {
  readonly runtimeInstanceId: string;
  readonly seq: number;
  readonly at: string;
  readonly rooms: unknown[];
  readonly workItems: unknown[];
  readonly pendingApprovals: unknown[];
  readonly outboxByStatus: Record<string, number>;
};

export type HistoryPage = {
  readonly roomId: string;
  readonly items: unknown[];
  readonly nextBefore: { createdAt: string; messageId: string } | null;
  readonly windowLimit: number;
};
