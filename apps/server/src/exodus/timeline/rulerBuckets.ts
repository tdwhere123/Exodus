import { PositiveInt, type ProjectId } from "@exodus/contracts/protocol/identity";
import {
  ChapterAnchor,
  TimelineRulerBucket,
  type ChapterAnchorKind,
} from "@exodus/contracts/conversation";

import type { ConversationTimelineEntry } from "../chapters/chapterStore.ts";

const ANCHOR_PRIORITY: Record<ChapterAnchorKind, number> = {
  user_mark: 0,
  project_switch: 1,
  date_boundary: 2,
  compaction_hint: 3,
};

function pickRepresentativeAnchor(
  entriesInBucket: ReadonlyArray<ChapterAnchor>,
): ChapterAnchor | null {
  if (entriesInBucket.length === 0) return null;
  let best = entriesInBucket[0]!;
  for (let index = 1; index < entriesInBucket.length; index++) {
    const candidate = entriesInBucket[index]!;
    const bestRank = ANCHOR_PRIORITY[best.kind];
    const candidateRank = ANCHOR_PRIORITY[candidate.kind];
    if (
      candidateRank < bestRank ||
      (candidateRank === bestRank && candidate.displayOrder < best.displayOrder)
    ) {
      best = candidate;
    }
  }
  return best;
}

function collectBucketProjectIds(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  startIdx: number,
  endIdx: number,
): ReadonlyArray<ProjectId> {
  const seen = new Set<ProjectId>();
  for (let index = startIdx; index <= endIdx; index++) {
    const projectId = entries[index]?.projectId;
    if (projectId !== null && projectId !== undefined) {
      seen.add(projectId);
    }
  }
  return [...seen];
}

export function computeRulerBuckets(input: {
  readonly entries: ReadonlyArray<ConversationTimelineEntry>;
  readonly anchors: ReadonlyArray<ChapterAnchor>;
  readonly bucketCount: number;
}): ReadonlyArray<TimelineRulerBucket> {
  const { entries, anchors } = input;
  const total = entries.length;
  if (total === 0) return [];
  const count = Math.max(1, Math.min(512, Math.floor(input.bucketCount), total));

  const buckets: Array<TimelineRulerBucket> = [];
  for (let bucketIndex = 0; bucketIndex < count; bucketIndex++) {
    const startDisplayOrder = Math.floor((bucketIndex * total) / count);
    const endDisplayOrder = Math.floor(((bucketIndex + 1) * total) / count) - 1;
    const turnCount = PositiveInt.make(endDisplayOrder - startDisplayOrder + 1);
    const anchorsInRange = anchors.filter(
      (anchor) =>
        anchor.displayOrder >= startDisplayOrder && anchor.displayOrder <= endDisplayOrder,
    );
    const representativeAnchor = pickRepresentativeAnchor(anchorsInRange);
    const midpointEntry = entries[Math.floor((startDisplayOrder + endDisplayOrder) / 2)]!;
    const matchedAnchorEntry =
      representativeAnchor !== null && representativeAnchor.turnItemId !== null
        ? entries.find(
            (entry) =>
              entry.displayOrder >= startDisplayOrder &&
              entry.displayOrder <= endDisplayOrder &&
              entry.bindingId === representativeAnchor.bindingId &&
              entry.turnItemId === representativeAnchor.turnItemId,
          )
        : undefined;
    const repEntry = matchedAnchorEntry ?? midpointEntry;

    buckets.push({
      bucketIndex,
      startOffset: startDisplayOrder / total,
      endOffset: (endDisplayOrder + 1) / total,
      startDisplayOrder,
      endDisplayOrder,
      turnCount,
      representativeAnchorId: representativeAnchor?.anchorId ?? null,
      representativeBindingId: repEntry.bindingId,
      representativeThreadId: repEntry.threadId,
      representativeTurnItemId: repEntry.turnItemId,
      projectIds: collectBucketProjectIds(entries, startDisplayOrder, endDisplayOrder),
    });
  }
  return buckets;
}
