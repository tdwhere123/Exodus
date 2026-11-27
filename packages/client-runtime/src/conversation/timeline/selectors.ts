import type {
  ChapterAnchor,
  ChapterAnchorProjection,
  ForkAnchorL1,
  TimelineAnchorL1,
  TimelineRulerBucket,
  TimelineRulerResponse,
  TimelineWindowAroundResponse,
  WorkerDispatchAnchorL1,
} from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";

import { type DomainProjectionState } from "../../protocol/projection/projectionReducer.ts";

function isChapterAnchor(anchor: TimelineAnchorL1): anchor is ChapterAnchor {
  return anchor.kind !== "fork_cut_point" && anchor.kind !== "worker_dispatch";
}

export function selectChapterAnchorsForConversation(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ReadonlyArray<ChapterAnchorProjection> {
  return Object.values(state.chapterAnchors)
    .filter((anchor) => anchor.conversationId === conversationId && anchor.deletedAt === null)
    .sort(
      (left, right) =>
        left.displayOrder - right.displayOrder ||
        left.anchoredAt.localeCompare(right.anchoredAt) ||
        left.anchorId.localeCompare(right.anchorId),
    );
}

export function selectChapterHeadingsOnly(
  state: DomainProjectionState,
  conversationId: ConversationId,
): ReadonlyArray<ChapterAnchorProjection> {
  return selectChapterAnchorsForConversation(state, conversationId).filter(
    (anchor) => anchor.kind !== "compaction_hint",
  );
}

export function selectActiveChapterAnchorForDisplayOrder(
  anchors: ReadonlyArray<TimelineAnchorL1>,
  displayOrder: number,
): ChapterAnchor | null {
  let active: ChapterAnchor | null = null;
  for (const anchor of anchors) {
    if (!isChapterAnchor(anchor)) continue;
    if (anchor.deletedAt !== null) continue;
    if (anchor.displayOrder > displayOrder) break;
    active = anchor;
  }
  return active;
}

export function selectForkCutPointAnchors(
  anchors: ReadonlyArray<TimelineAnchorL1>,
): ReadonlyArray<ForkAnchorL1> {
  return anchors.filter((anchor): anchor is ForkAnchorL1 => anchor.kind === "fork_cut_point");
}

export function selectWorkerDispatchAnchors(
  anchors: ReadonlyArray<TimelineAnchorL1>,
): ReadonlyArray<WorkerDispatchAnchorL1> {
  return anchors.filter(
    (anchor): anchor is WorkerDispatchAnchorL1 => anchor.kind === "worker_dispatch",
  );
}

export function selectAnchorsForWindow(
  window: TimelineWindowAroundResponse,
): ReadonlyArray<TimelineAnchorL1> {
  return window.anchorsInWindow;
}

export function selectRulerBucketAtOffset(
  ruler: TimelineRulerResponse,
  offset: number,
): TimelineRulerBucket | null {
  if (ruler.buckets.length === 0) return null;
  const clamped = Math.max(0, Math.min(1, offset));
  for (const bucket of ruler.buckets) {
    if (clamped >= bucket.startOffset && clamped <= bucket.endOffset) {
      return bucket;
    }
  }
  return ruler.buckets[ruler.buckets.length - 1] ?? null;
}

export function isChapterAnchorRenamable(anchor: ChapterAnchor): boolean {
  return anchor.deletedAt === null && anchor.kind !== "compaction_hint";
}

export function isChapterAnchorDeletable(anchor: ChapterAnchor): boolean {
  return anchor.deletedAt === null && anchor.kind === "user_mark";
}
