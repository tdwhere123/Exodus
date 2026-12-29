import type { ChapterAnchor, TimelineAnchorL1 } from "@exodus/contracts/conversation";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import type { VerifiedHumanPrincipal } from "../../access/session/HumanPrincipal.ts";
import {
  readConversationAnchorsInTx,
  readConversationTimelineEntriesInTx,
  type ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";
import {
  readForkAnchorsForConversationInTx,
  readWorkerDispatchAnchorsForConversationInTx,
} from "../fork/forkStore.ts";
import { readMatterTimelineInTx } from "./matterTimeline.ts";
import { readTimelineSnapshotVersionInTx } from "./timelineCursor.ts";

export function resolveAnchorEntryIndex(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  anchor: Pick<ChapterAnchor, "bindingId" | "turnItemId" | "displayOrder" | "anchoredAt">,
  indexByBindingAndItem?: ReadonlyMap<string, number>,
): number | undefined {
  if (anchor.turnItemId !== null) {
    if (indexByBindingAndItem !== undefined) {
      return indexByBindingAndItem.get(`${anchor.bindingId}:${anchor.turnItemId}`);
    }
    const exact = entries.findIndex(
      (entry) => entry.bindingId === anchor.bindingId && entry.turnItemId === anchor.turnItemId,
    );
    return exact >= 0 ? exact : undefined;
  }
  const anchorMs = Date.parse(anchor.anchoredAt);
  if (!Number.isNaN(anchorMs)) {
    for (let index = 0; index < entries.length; index++) {
      const entry = entries[index]!;
      if (entry.bindingId !== anchor.bindingId) continue;
      const entryMs = Date.parse(entry.createdAt);
      if (!Number.isNaN(entryMs) && entryMs >= anchorMs) return index;
    }
  }
  for (let index = Math.max(0, anchor.displayOrder); index < entries.length; index++) {
    if (entries[index]!.bindingId === anchor.bindingId) return index;
  }
  return undefined;
}

function resolveLiveAnchors(
  entries: ReadonlyArray<ConversationTimelineEntry>,
  anchors: ReadonlyArray<ChapterAnchor>,
): ReadonlyArray<ChapterAnchor> {
  const indexByBindingAndItem = new Map<string, number>();
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    indexByBindingAndItem.set(`${entry.bindingId}:${entry.turnItemId}`, index);
  }
  return anchors.map((anchor) => {
    const matchedOrder = resolveAnchorEntryIndex(entries, anchor, indexByBindingAndItem);
    if (matchedOrder === undefined) return anchor;
    return matchedOrder === anchor.displayOrder
      ? anchor
      : { ...anchor, displayOrder: matchedOrder };
  });
}

export const loadTimelineReadContextInTx = Effect.fn("ExodusTimelineQuery.loadContextInTx")(
  function* (
    sql: SqlClient.SqlClient,
    conversationId: ConversationId,
    scope?: {
      readonly matterId: string;
      readonly principal: VerifiedHumanPrincipal | undefined;
      readonly authorization: SourceAuthorization["Service"] | undefined;
    },
  ) {
    const loaded = yield* readConversationTimelineEntriesInTx(sql, conversationId, scope?.matterId);
    if (loaded === undefined || (scope !== undefined && loaded.conversation.kind !== "main")) {
      return yield* Effect.fail({ _tag: "conversation_not_found", conversationId } as const);
    }
    const storedAnchors = yield* readConversationAnchorsInTx(sql, conversationId);
    const timeline =
      scope === undefined ? loaded : yield* readMatterTimelineInTx(sql, loaded, scope);
    const resolvedChapterAnchors =
      scope === undefined
        ? resolveLiveAnchors(timeline.entries, storedAnchors)
        : storedAnchors.flatMap((anchor) => {
            // Automatic compaction/handoff titles and metadata can summarize other scopes.
            if (anchor.kind !== "user_mark" || anchor.turnItemId === null) return [];
            const entry = timeline.entries.find(
              (candidate) =>
                candidate.bindingId === anchor.bindingId &&
                candidate.threadId === anchor.threadId &&
                candidate.turnItemId === anchor.turnItemId,
            );
            if (entry === undefined) return [];
            return [{ ...anchor, displayOrder: entry.displayOrder, metadata: {} }];
          });
    const forkAnchors =
      scope === undefined
        ? yield* readForkAnchorsForConversationInTx(sql, conversationId, timeline.entries)
        : [];
    const workerAnchors =
      scope === undefined
        ? yield* readWorkerDispatchAnchorsForConversationInTx(
            sql,
            conversationId,
            timeline.entries,
            timeline.bindings,
          )
        : [];
    const resolvedAnchors: ReadonlyArray<TimelineAnchorL1> = [
      ...resolvedChapterAnchors,
      ...forkAnchors,
      ...workerAnchors,
    ].toSorted(
      (left, right) =>
        left.displayOrder - right.displayOrder ||
        left.anchoredAt.localeCompare(right.anchoredAt) ||
        left.anchorId.localeCompare(right.anchorId),
    );
    const snapshotVersion = yield* readTimelineSnapshotVersionInTx(
      sql,
      conversationId,
      timeline.bindings.map((binding) => binding.threadId),
    );
    return { timeline, resolvedChapterAnchors, resolvedAnchors, snapshotVersion };
  },
);
