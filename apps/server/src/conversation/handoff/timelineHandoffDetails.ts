import type { ChapterAnchor, TimelineHandoffDetails } from "@exodus/contracts/conversation";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { readContextEvidence } from "../../execution/context/contextEvidence.ts";
import {
  authorizePinnedSource,
  authorizeSummaryOriginBinding,
} from "../../execution/context/dynamicContext.ts";
import {
  readCompactionRecordByIdInTx,
  readHandoffEvidenceByIdInTx,
  type ConversationTimelineEntry,
} from "../chapter/chapterStore.ts";
import { readHandoffConstituentsById } from "./handoffEvidence.ts";

const pairKey = (left: string, right: string | number) => `${left.length}:${left}${right}`;

const matchesSource = (left: SourceRevisionRef, right: SourceRevisionRef) =>
  left.sourceId === right.sourceId && left.revision === right.revision;

const unavailableDetail = {
  status: "unavailable",
  summary: null,
  sources: [],
  hasOmissions: false,
} satisfies TimelineHandoffDetails;

export const readTimelineHandoffDetailsInTx = Effect.fn("TimelineHandoff.readDetails")(
  function* (
    sql: SqlClient.SqlClient,
    anchor: Pick<ChapterAnchor, "metadata" | "conversationId" | "bindingId" | "threadId">,
    entries: ReadonlyArray<ConversationTimelineEntry>,
    authorization: SourceAuthorization["Service"] | undefined,
  ) {
    const handoffId = anchor.metadata.handoffId;
    if (handoffId === undefined || authorization === undefined) return unavailableDetail;
    const record = yield* readHandoffEvidenceByIdInTx(sql, handoffId);
    if (
      record === undefined ||
      record.conversationId !== anchor.conversationId ||
      record.targetBindingId !== anchor.bindingId
    )
      return unavailableDetail;
    const caller = yield* authorization.readLiveCallerByThread(anchor.threadId);
    if (caller?.kind !== "bot_main" || caller.bindingId !== anchor.bindingId) {
      return unavailableDetail;
    }
    if (record.deliveredAt === null || record.targetRunId === null) {
      return { ...unavailableDetail, status: "pending" } satisfies TimelineHandoffDetails;
    }

    const submitted = (yield* readContextEvidence(record.targetRunId)).filter(
      (evidence) => evidence.status === "submitted",
    );
    if (submitted.length === 0) return unavailableDetail;
    const authorizeReadOnly = {
      authorizeProjectAccess: authorization.checkProjectAccessReadOnly,
      authorizeSourceRead: authorization.authorizeHistorySourceReadOnly,
    };
    const mainLocators = new Map(
      entries
        .filter(
          ({ messageId, itemType }) =>
            messageId !== null && (itemType === "user_message" || itemType === "assistant_message"),
        )
        .map((entry) => [pairKey(entry.threadId, entry.messageId ?? ""), entry]),
    );
    const sources: Array<TimelineHandoffDetails["sources"][number]> = [];
    let hasOmissions = record.excludedSources.length > 0 || record.droppedMixedSummary;
    const unique = new Set<string>();
    const pinned = (yield* readHandoffConstituentsById(handoffId))?.constituentSources ?? [];
    const selectedSources = submitted.flatMap((evidence) =>
      evidence.selectedSources.filter((item) => item.handoffId === handoffId),
    );
    for (const ref of record.includedSources) {
      const key = pairKey(ref.sourceId, ref.revision);
      if (unique.has(key)) continue;
      unique.add(key);
      if (!selectedSources.some((selected) => matchesSource(selected, ref))) continue;
      const source = yield* authorizePinnedSource(caller, authorizeReadOnly, ref, true);
      if (typeof source === "string") {
        hasOmissions = true;
        continue;
      }
      if (source.locator.kind !== "thread_message") continue;
      const entry = mainLocators.get(pairKey(source.locator.threadId, source.locator.messageId));
      if (entry === undefined || entry.messageStreaming) continue;
      sources.push({
        bindingId: entry.bindingId,
        turnItemId: entry.turnItemId,
        author: entry.itemType === "user_message" ? "user" : "assistant",
      });
      if (sources.length === 8) break;
    }
    let summary: string | null = null;
    if (!record.droppedMixedSummary && record.compactionId !== null) {
      const compacted = yield* readCompactionRecordByIdInTx(sql, record.compactionId);
      if (
        compacted?.conversationId === anchor.conversationId &&
        pinned.length > 0 &&
        pinned.length === compacted.constituentSources.length &&
        pinned.every((ref, ordinal) =>
          matchesSource(ref, compacted.constituentSources[ordinal]!),
        ) &&
        submitted.some((evidence) =>
          pinned.every((ref) =>
            evidence.selectedSources.some(
              (selected) =>
                selected.handoffId === handoffId &&
                selected.category === "handoff_summary" &&
                matchesSource(selected, ref),
            ),
          ),
        )
      ) {
        const origin = yield* authorizeSummaryOriginBinding(
          caller,
          authorizeReadOnly,
          compacted.bindingId,
        );
        if (origin === "ok") {
          const allowed = yield* Effect.forEach(pinned, (ref) =>
            authorizePinnedSource(caller, authorizeReadOnly, ref, true).pipe(
              Effect.map((source) => typeof source !== "string"),
            ),
          );
          if (allowed.every(Boolean)) summary = compacted.summaryText.slice(0, 2_000);
        }
      }
      if (summary === null) hasOmissions = true;
    }
    return { status: "delivered", summary, sources, hasOmissions } satisfies TimelineHandoffDetails;
  },
  Effect.orElseSucceed(() => unavailableDetail),
);
