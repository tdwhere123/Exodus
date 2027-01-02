import {
  makeConversationMarkAllReadEnvelope,
  makeConversationMarkReadEnvelope,
} from "@exodus/client-runtime/conversation";
import type {
  ConversationReadAnchor,
  ConversationReadState,
  RoomMessage,
  TimelineWindowItem,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import { useEffect, useLayoutEffect, useState } from "react";

import {
  compareTimelineItems,
  readAnchorKey,
  roomReadAheadGap,
  roomReadAnchor,
  timelineItemKey,
  timelineReadAnchor,
} from "./timelineState";
import { rowIsOnScreen, viewportAtEnd } from "./viewport/timelineViewportGeometry";

/** A read target is determined only by canonical history, not presentation-only rows. */
export function deriveViewportReadTarget(
  items: readonly TimelineWindowItem[],
  roomMessages: readonly RoomMessage[],
  readState: ConversationReadState | null,
  cursorItem: TimelineWindowItem | null | undefined,
) {
  const committed = readState?.cursor ?? null;
  const latestRoom = roomMessages.findLast((message) => roomReadAnchor(message) !== null);
  const latestItem = items.findLast((item) => timelineReadAnchor(item) !== null);
  const latest = latestRoom
    ? roomReadAnchor(latestRoom)
    : latestItem
      ? timelineReadAnchor(latestItem)
      : null;
  const latestKey = latest ? readAnchorKey(latest) : null;
  const gapAnchor = roomReadAheadGap(roomMessages, latest, readState);
  const committedItem =
    committed?.kind === "timeline_item"
      ? (items.find((item) => timelineItemKey(item) === readAnchorKey(committed)) ?? cursorItem)
      : null;
  const isNewerThanCommitted =
    latest?.kind === "room_seq" && committed?.kind === "room_seq"
      ? latest.roomId === committed.roomId && latest.seq > committed.seq
      : Boolean(latestItem && committedItem && compareTimelineItems(latestItem, committedItem) > 0);
  return {
    latest: gapAnchor ?? latest,
    latestKey,
    gapAnchor,
    committed,
    canAdvanceCommitted: gapAnchor !== null || isNewerThanCommitted,
  };
}

export type ViewportReadTarget = ReturnType<typeof deriveViewportReadTarget>;

/** Inspect the real mounted canonical row at the tail, or a visible finalized Room gap. */
export function isViewportReadTargetVisible(
  viewport: HTMLElement | null | undefined,
  target: ViewportReadTarget,
) {
  if (!viewport || viewport.closest("[inert]")) return false;
  if (target.gapAnchor) {
    const row = viewport.querySelector<HTMLElement>(
      `[data-room-row-key="${CSS.escape(readAnchorKey(target.gapAnchor))}"]`,
    );
    return Boolean(row && rowIsOnScreen(row, viewport));
  }
  if (target.latestKey === null || !viewportAtEnd(viewport)) return false;
  const key = CSS.escape(target.latestKey);
  // Virtualized rows can keep the same identity when the latest pointer changes.
  // Match their permanent canonical key rather than relying on a re-rendered marker.
  const row = viewport.querySelector<HTMLElement>(
    `[data-timeline-latest="${key}"], [data-timeline-row-key="${key}"] > [data-slot="conversation-timeline-message"]`,
  );
  return Boolean(row && rowIsOnScreen(row, viewport));
}

interface ViewportReadInput {
  readonly visible: boolean;
  readonly isViewingHistory: boolean;
  readonly latest: ConversationReadAnchor | null;
  readonly committed: ConversationReadAnchor | null;
  readonly canAdvanceCommitted: boolean;
  readonly isLatestInViewport: () => boolean;
  readonly dispatch: (envelope: CommandEnvelope) => Promise<CommandReceipt>;
  readonly requestId: () => string;
}

interface ReadCursorClock {
  readonly now: () => number;
  readonly schedule: (callback: () => void, delay: number) => () => void;
}

interface ReadCursorOptions {
  readonly clock?: ReadCursorClock;
  readonly isDocumentVisible?: () => boolean;
  readonly dwellMs?: number;
}

interface ReadDwell {
  readonly key: string;
  readonly startedAt: number;
}

function readCandidate(input: ViewportReadInput | null, documentVisible: boolean) {
  if (!input?.visible || !documentVisible || input.isViewingHistory || !input.latest) return null;
  if (
    input.committed &&
    (input.committed.kind !== input.latest.kind ||
      readAnchorKey(input.committed) === readAnchorKey(input.latest) ||
      !input.canAdvanceCommitted)
  )
    return null;
  // An already-committed or ineligible anchor needs no DOM geometry read.
  return input.isLatestInViewport() ? input.latest : null;
}

function nextDwell(previous: ReadDwell | null, key: string | null, now: number): ReadDwell | null {
  if (key === null) return null;
  return previous?.key === key ? previous : { key, startedAt: now };
}

const browserClock: ReadCursorClock = {
  now: () => performance.now(),
  schedule: (callback, delay) => {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  },
};
const isVisibleDocument = () =>
  typeof document !== "undefined" && document.visibilityState === "visible";

export function createViewportReadCursorController(
  conversationId: ConversationId,
  {
    clock = browserClock,
    dwellMs = 1_000,
    isDocumentVisible = isVisibleDocument,
  }: ReadCursorOptions = {},
) {
  let input: ViewportReadInput | null = null;
  let dwell: ReadDwell | null = null;
  let cancelTimer: (() => void) | undefined;
  const settledKeys = new Set<string>();
  let failedKey: string | null = null;
  let current: CommandEnvelope | null = null;
  let sentKey: string | null = null;
  const unconfirmed = new Map<string, CommandEnvelope>();
  let markAllInFlight = false;
  let unresolvedMarkAll: CommandEnvelope | null = null;

  function reconcile(envelope: CommandEnvelope, receipt: CommandReceipt) {
    if (receipt.requestId !== envelope.requestId || receipt.command !== envelope.command) {
      throw new Error("Read cursor receipt does not match the request");
    }
    return receipt.outcome.kind === "success";
  }

  async function sendRead(key: string, anchor: ConversationReadAnchor) {
    if (!input || current) return;
    const envelope =
      unconfirmed.get(key) ??
      makeConversationMarkReadEnvelope({ requestId: input.requestId(), conversationId, anchor });
    current = envelope;
    try {
      const receipt = await input.dispatch(envelope);
      if (reconcile(envelope, receipt)) settledKeys.add(key);
      else failedKey = key;
      unconfirmed.delete(key);
    } catch {
      unconfirmed.set(key, envelope);
      failedKey = key;
    } finally {
      current = null;
      refresh();
    }
  }

  function refresh(userSent = false) {
    cancelTimer?.();
    cancelTimer = undefined;
    const anchor = readCandidate(input, isDocumentVisible());
    const key = anchor ? readAnchorKey(anchor) : null;
    dwell = nextDwell(dwell, key, clock.now());
    if (key !== sentKey || userSent) sentKey = userSent ? key : null;
    if (key !== failedKey || userSent) failedKey = null;
    if (
      !dwell ||
      !anchor ||
      current ||
      markAllInFlight ||
      settledKeys.has(dwell.key) ||
      key === failedKey
    )
      return;

    const remaining = dwell.startedAt + dwellMs - clock.now();
    if (remaining <= 0 || key === sentKey) {
      sentKey = null;
      void sendRead(dwell.key, anchor);
    } else {
      cancelTimer = clock.schedule(() => refresh(), remaining);
    }
  }

  async function markAllRead() {
    if (!input || markAllInFlight) return null;
    const envelope =
      unresolvedMarkAll ??
      makeConversationMarkAllReadEnvelope({ requestId: input.requestId(), conversationId });
    markAllInFlight = true;
    try {
      const receipt = await input.dispatch(envelope);
      const success = reconcile(envelope, receipt);
      unresolvedMarkAll = null;
      if (receipt.command === "conversation.markAllRead" && receipt.outcome.kind === "success") {
        const cursor = receipt.outcome.value.updatedStates.find(
          (state) => state.conversationId === conversationId,
        )?.cursor;
        if (cursor) settledKeys.add(readAnchorKey(cursor));
      }
      return success;
    } catch {
      unresolvedMarkAll = envelope;
      return false;
    } finally {
      markAllInFlight = false;
      refresh();
    }
  }

  return {
    update(next: ViewportReadInput | null) {
      input = next;
      refresh();
    },
    refresh: () => refresh(),
    notifyUserSent: () => refresh(true),
    markAllRead,
  };
}

export function useViewportReadCursor(
  conversationId: ConversationId,
  input: ViewportReadInput,
  options?: ReadCursorOptions,
) {
  // The timeline view is keyed by conversation and environment.
  const [controller] = useState(() => createViewportReadCursorController(conversationId, options));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Update the viewport timer only after its corresponding DOM has committed.
  useLayoutEffect(() => {
    controller.update(input);
  }, [controller, input]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Cancel viewport dwell when the DOM is unmounted.
  useLayoutEffect(() => () => controller.update(null), [controller]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Reset dwell when the browser reports a visibility change.
  useEffect(() => {
    document.addEventListener("visibilitychange", controller.refresh);
    return () => document.removeEventListener("visibilitychange", controller.refresh);
  }, [controller]);

  return controller;
}
