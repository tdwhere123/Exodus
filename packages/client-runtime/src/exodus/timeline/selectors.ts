import type {
  ChapterAnchor,
  ChapterAnchorProjection,
  ConversationId,
  TimelineRulerBucket,
  TimelineRulerResponse,
} from "@exodus/contracts/exodus";

import { type DomainProjectionState } from "../projectionReducer.ts";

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
  anchors: ReadonlyArray<ChapterAnchor>,
  displayOrder: number,
): ChapterAnchor | null {
  let active: ChapterAnchor | null = null;
  for (const anchor of anchors) {
    if (anchor.deletedAt !== null) continue;
    if (anchor.displayOrder > displayOrder) break;
    active = anchor;
  }
  return active;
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
