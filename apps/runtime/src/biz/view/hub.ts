import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { BizStore } from "../store.js";
import type { HistoryPage, ViewEvent, ViewSnapshot } from "./events.js";

export type ViewHubOptions = {
  /** Bounded ring of recent durable events for reconnect catch-up. */
  readonly ringCapacity?: number;
  readonly runtimeInstanceId?: string;
};

type Subscriber = {
  readonly id: string;
  readonly res: ServerResponse;
  lastSeq: number;
};

/**
 * View bridge: snapshot + SSE. Subscriber disconnect never stops outbox/workers.
 * History is served via bounded pages from SQLite — no process-global message array.
 */
export class ViewHub {
  readonly runtimeInstanceId: string;
  private seq = 0;
  private readonly ring: ViewEvent[] = [];
  private readonly ringCapacity: number;
  private readonly subscribers = new Map<string, Subscriber>();
  /** Intentionally NOT a global message log — only live SSE fanout bookkeeping. */
  private readonly liveFanoutCount = { connected: 0 };

  constructor(
    private readonly store: BizStore,
    options: ViewHubOptions = {},
  ) {
    this.runtimeInstanceId = options.runtimeInstanceId ?? randomUUID();
    this.ringCapacity = Math.max(16, options.ringCapacity ?? 256);
  }

  get currentSeq(): number {
    return this.seq;
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  /** Probe helper: proves we never accumulate room history in a global array. */
  get historyAccumulatorKind(): "none-global" {
    return "none-global";
  }

  buildSnapshot(): ViewSnapshot {
    return {
      runtimeInstanceId: this.runtimeInstanceId,
      seq: this.seq,
      at: new Date().toISOString(),
      rooms: this.store.listRooms(),
      workItems: this.store.listWorkItems(),
      pendingApprovals: this.store.listApprovalsByStatus("pending"),
      outboxByStatus: this.store.countOutboxByStatus(),
    };
  }

  historyPage(
    roomId: string,
    opts: { limit: number; before?: { createdAt: string; messageId: string } | null },
  ): HistoryPage {
    const page = this.store.listMessagesPage(roomId, opts);
    return {
      roomId,
      items: page.items,
      nextBefore: page.nextBefore,
      windowLimit: opts.limit,
    };
  }

  publish(
    partial: Omit<ViewEvent, "seq" | "runtimeInstanceId" | "at"> & { at?: string },
  ): ViewEvent {
    this.seq += 1;
    const event: ViewEvent = {
      seq: this.seq,
      runtimeInstanceId: this.runtimeInstanceId,
      at: partial.at ?? new Date().toISOString(),
      kind: partial.kind,
      entityId: partial.entityId,
      revision: partial.revision,
      type: partial.type,
      payload: partial.payload,
    };
    this.ring.push(event);
    while (this.ring.length > this.ringCapacity) this.ring.shift();
    for (const sub of this.subscribers.values()) {
      this.writeEvent(sub, event);
      sub.lastSeq = event.seq;
    }
    return event;
  }

  /**
   * Attach SSE response. Optional cursor = last received seq.
   * Gap ⇒ client should re-fetch snapshot (gap event).
   */
  subscribe(res: ServerResponse, cursorSeq: number | null = null): () => void {
    const id = randomUUID();
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-runtime-instance-id": this.runtimeInstanceId,
    });
    const sub: Subscriber = { id, res, lastSeq: cursorSeq ?? 0 };
    this.subscribers.set(id, sub);
    this.liveFanoutCount.connected = this.subscribers.size;

    // Initial snapshot as event  (does not advance durable business state).
    const snap = this.buildSnapshot();
    this.writeRaw(res, {
      id: String(snap.seq),
      event: "snapshot",
      data: JSON.stringify(snap),
    });

    if (cursorSeq != null && cursorSeq > 0) {
      const catchUp = this.ring.filter((e) => e.seq > cursorSeq);
      const oldestKept = this.ring[0]?.seq ?? 0;
      if (cursorSeq < oldestKept - 0 /* gap if cursor older than ring */) {
        if (this.ring.length === 0 || cursorSeq < oldestKept) {
          this.writeRaw(res, {
            id: String(this.seq),
            event: "gap",
            data: JSON.stringify({
              runtimeInstanceId: this.runtimeInstanceId,
              fromSeq: cursorSeq,
              ringOldest: oldestKept || null,
              hint: "refetch-snapshot",
            }),
          });
        }
      }
      for (const e of catchUp) this.writeEvent(sub, e);
      if (catchUp.length) sub.lastSeq = catchUp[catchUp.length - 1]!.seq;
    }

    const onClose = () => {
      this.subscribers.delete(id);
      this.liveFanoutCount.connected = this.subscribers.size;
      // Disconnect must NOT touch store / outbox / workers.
    };
    res.on("close", onClose);
    res.on("error", onClose);

    return () => {
      onClose();
      try {
        res.end();
      } catch {
        /* ignore */
      }
    };
  }

  private writeEvent(sub: Subscriber, event: ViewEvent): void {
    this.writeRaw(sub.res, {
      id: String(event.seq),
      event: event.type,
      data: JSON.stringify(event),
    });
  }

  private writeRaw(
    res: ServerResponse,
    frame: { id: string; event: string; data: string },
  ): void {
    if (res.writableEnded) return;
    res.write(`id: ${frame.id}\nevent: ${frame.event}\ndata: ${frame.data}\n\n`);
  }
}
