import { makeTimelineSearchRequest } from "@exodus/client-runtime/conversation/timeline";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { TimelineSearchHit } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useState } from "react";

import { readTimelineSearch } from "~/domains/conversation/timeline/ConversationTimelineView";
import { useAtomCommand } from "~/state/use-atom-command";

export interface ContactChatHit {
  readonly id: string;
  readonly conversationId: ConversationId;
  readonly title: string;
  readonly snippet: string;
  readonly bindingId: TimelineSearchHit["bindingId"];
  readonly turnItemId: TimelineSearchHit["turnItemId"];
  readonly roomSeq: number | undefined;
  readonly scope: "current" | "other";
}

export type ContactChatSearchStatus = "idle" | "pending" | "ready" | "limited" | "error";

const HITS_PER_CONVERSATION = 3;
const SHOWN_HIT_LIMIT = 8;
export const CONTACT_CHAT_SEARCH_DEBOUNCE_MS = 200;
export const CONTACT_CHAT_SEARCH_CONCURRENCY = 4;

export interface ContactChatSearchTarget {
  readonly conversationId: ConversationId;
  readonly scope: "current" | "other";
}

export interface ContactChatSearchProgress {
  readonly hits: readonly ContactChatHit[];
  readonly matchedHitCount: number;
  readonly hasMoreInConversation: boolean;
  readonly completed: number;
  readonly total: number;
  readonly failed: boolean;
}

/** Re-label hits for the conversation now on screen without searching again. */
export function retargetContactChatHits(
  hits: readonly ContactChatHit[],
  activeConversationId: ConversationId | null,
): readonly ContactChatHit[] {
  const current: ContactChatHit[] = [];
  const other: ContactChatHit[] = [];
  for (const hit of hits) {
    const scope: ContactChatHit["scope"] =
      hit.conversationId === activeConversationId ? "current" : "other";
    const next = scope === hit.scope ? hit : { ...hit, scope };
    (scope === "current" ? current : other).push(next);
  }
  return [...current, ...other];
}

export function prioritizeContactChatHits(
  targets: readonly ContactChatSearchTarget[],
  groups: readonly (readonly ContactChatHit[] | undefined)[],
): readonly ContactChatHit[] {
  const ranked: Array<{
    readonly scopeRank: number;
    readonly index: number;
    readonly hits: readonly ContactChatHit[];
  }> = [];
  for (let index = 0; index < targets.length; index += 1) {
    const hits = groups[index];
    const target = targets[index];
    if (!target || hits === undefined || hits.length === 0) continue;
    ranked.push({
      scopeRank: target.scope === "current" ? 0 : 1,
      index,
      hits,
    });
  }
  ranked.sort((left, right) => left.scopeRank - right.scopeRank || left.index - right.index);
  return ranked.flatMap((entry) => entry.hits);
}

export function contactChatSearchStatus(
  progress: ContactChatSearchProgress,
): Exclude<ContactChatSearchStatus, "idle"> {
  if (progress.completed < progress.total) return "pending";
  return contactChatCoverageStatus({
    failed: progress.failed,
    hasMoreInConversation: progress.hasMoreInConversation,
    matchedHitCount: progress.matchedHitCount,
    shownHitCount: progress.hits.length,
  });
}

export function startContactChatSearch(input: {
  readonly targets: readonly ContactChatSearchTarget[];
  readonly debounceMs: number;
  readonly concurrency: number;
  readonly search: (
    target: ContactChatSearchTarget,
    signal: AbortSignal,
  ) => Promise<{
    readonly failed: boolean;
    readonly hits: readonly ContactChatHit[];
    readonly hasMore?: boolean;
  }>;
  readonly onUpdate: (progress: ContactChatSearchProgress) => void;
}): { readonly cancel: () => void } {
  const controller = new AbortController();
  let cancelled = false;
  const timer = setTimeout(() => {
    void run().catch(() => undefined);
  }, input.debounceMs);

  const run = async () => {
    const groups: Array<readonly ContactChatHit[] | undefined> = [];
    let failed = false;
    let hasMoreInConversation = false;
    let completed = 0;
    let cursor = 0;
    const total = input.targets.length;
    if (total === 0) {
      if (!controller.signal.aborted) {
        input.onUpdate({
          hits: [],
          matchedHitCount: 0,
          hasMoreInConversation: false,
          completed: 0,
          total: 0,
          failed: false,
        });
      }
      return;
    }
    const worker = async () => {
      while (!controller.signal.aborted) {
        const index = cursor;
        cursor += 1;
        if (index >= total) return;
        const target = input.targets[index]!;
        let group: Awaited<ReturnType<typeof input.search>>;
        try {
          group = await input.search(target, controller.signal);
        } catch {
          if (controller.signal.aborted) return;
          group = { failed: true, hits: [] };
        }
        if (controller.signal.aborted) return;
        if (group.failed) failed = true;
        if (group.hasMore === true) hasMoreInConversation = true;
        groups[index] = group.hits;
        completed += 1;
        const ordered = prioritizeContactChatHits(input.targets, groups);
        input.onUpdate({
          hits: ordered.slice(0, SHOWN_HIT_LIMIT),
          matchedHitCount: ordered.length,
          hasMoreInConversation,
          completed,
          total,
          failed,
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(input.concurrency, total) }, () => worker()));
  };

  return {
    cancel() {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    },
  };
}

export function contactChatCoverageStatus(input: {
  readonly failed: boolean;
  readonly hasMoreInConversation: boolean;
  readonly matchedHitCount: number;
  readonly shownHitCount: number;
}): "error" | "limited" | "ready" {
  if (input.failed) return "error";
  if (input.hasMoreInConversation || input.matchedHitCount > input.shownHitCount) return "limited";
  return "ready";
}

export function planContactChatSearch(input: {
  readonly query: string;
  readonly conversationIds: readonly ConversationId[];
  readonly activeConversationId: ConversationId | null;
}): {
  readonly current: ConversationId | null;
  readonly others: readonly ConversationId[];
  readonly othersLimited: boolean;
} {
  const needle = input.query.trim();
  if (needle.length === 0) return { current: null, others: [], othersLimited: false };
  const current = input.activeConversationId;
  const others: ConversationId[] = [];
  for (const conversationId of input.conversationIds) {
    if (current !== null && conversationId === current) continue;
    others.push(conversationId);
  }
  return { current, others, othersLimited: false };
}

export function planPreviewChatHits(input: {
  readonly query: string;
  readonly activeConversationId: ConversationId | null;
  readonly coveredConversationIds: ReadonlySet<string>;
  readonly previews: Readonly<Record<string, string>>;
  readonly limit: number;
}): ReadonlyArray<{
  readonly id: string;
  readonly conversationId: ConversationId;
  readonly snippet: string;
  readonly scope: "current" | "other";
}> {
  const needle = input.query.trim().toLowerCase();
  if (needle.length === 0 || input.limit <= 0) return [];
  const hits: Array<{
    readonly id: string;
    readonly conversationId: ConversationId;
    readonly snippet: string;
    readonly scope: "current" | "other";
  }> = [];
  for (const [conversationId, text] of Object.entries(input.previews)) {
    if (input.coveredConversationIds.has(conversationId)) continue;
    if (!text.toLowerCase().includes(needle)) continue;
    hits.push({
      id: `preview:${conversationId}`,
      conversationId: conversationId as ConversationId,
      snippet: text,
      scope: conversationId === input.activeConversationId ? "current" : "other",
    });
    if (hits.length >= input.limit) break;
  }
  return hits;
}

export function conversationSearchTitles(
  state: Pick<DomainProjectionState, "conversations" | "bots" | "rooms" | "forks">,
): ReadonlyMap<ConversationId, string> {
  const titles = new Map<ConversationId, string>();
  for (const conversation of Object.values(state.conversations)) {
    if (conversation.kind === "room") {
      const name = state.rooms[conversation.roomId]?.name.trim();
      if (name) titles.set(conversation.conversationId, name);
      continue;
    }
    const name = state.bots[conversation.botId]?.name.trim();
    if (name) titles.set(conversation.conversationId, name);
  }
  for (const fork of Object.values(state.forks)) {
    const title = fork.title.trim();
    if (title.length > 0) titles.set(fork.forkConversationId, title);
  }
  return titles;
}

export function useContactChatSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly query: string;
  readonly conversationIds: readonly ConversationId[];
  readonly activeConversationId: ConversationId | null;
  readonly titles?: ReadonlyMap<ConversationId, string>;
}): {
  readonly hits: readonly ContactChatHit[];
  readonly pending: boolean;
  readonly status: ContactChatSearchStatus;
} {
  const search = useAtomCommand(readTimelineSearch, { reportFailure: false });
  const plan = planContactChatSearch({
    query: input.query,
    conversationIds: input.conversationIds,
    activeConversationId: input.activeConversationId,
  });
  const needle = input.query.trim();
  // The active conversation changes hit scope and search order only. It is not part of
  // this key: selecting a hit must not cancel the search or wipe the list.
  const conversationKey = [...input.conversationIds].sort().join("\n");
  const coverageKey =
    input.environmentId === null || needle.length === 0 || conversationKey.length === 0
      ? ""
      : `${input.environmentId}\n${needle}\n${conversationKey}\n${plan.othersLimited ? "limited" : "full"}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly hits: readonly ContactChatHit[];
    readonly status: Exclude<ContactChatSearchStatus, "idle">;
  }>({ key: "", hits: [], status: "ready" });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads chat hits for the contacts search field
  useEffect(() => {
    if (coverageKey.length === 0 || input.environmentId === null) return;
    const environmentId = input.environmentId;
    const activeId = input.activeConversationId;
    const targets = [
      ...(activeId === null ? [] : [{ conversationId: activeId, scope: "current" as const }]),
      ...input.conversationIds
        .filter((conversationId) => conversationId !== activeId)
        .map((conversationId) => ({
          conversationId,
          scope: "other" as const,
        })),
    ];
    const searchRun = startContactChatSearch({
      targets,
      debounceMs: CONTACT_CHAT_SEARCH_DEBOUNCE_MS,
      concurrency: CONTACT_CHAT_SEARCH_CONCURRENCY,
      search: async (target, signal) => {
        try {
          const result = await search(
            {
              environmentId,
              input: makeTimelineSearchRequest({
                conversationId: target.conversationId,
                query: needle,
                limit: HITS_PER_CONVERSATION,
                order: "newest_first",
              }),
            },
            { signal },
          );
          if (result._tag === "Failure") return { failed: true as const, hits: [] };
          return {
            failed: false as const,
            hasMore: result.value.hasMore,
            hits: result.value.hits.map((hit) => ({
              id: `${hit.conversationId}:${hit.turnItemId}:${hit.roomSeq ?? ""}`,
              conversationId: hit.conversationId,
              title: "",
              snippet: hit.snippet,
              bindingId: hit.bindingId,
              turnItemId: hit.turnItemId,
              roomSeq: hit.roomSeq,
              scope: target.scope,
            })),
          };
        } catch {
          return { failed: true as const, hits: [] as const };
        }
      },
      onUpdate: (progress) => {
        setLoaded({
          key: coverageKey,
          hits: progress.hits,
          status: contactChatSearchStatus(progress),
        });
      },
    });
    return () => searchRun.cancel();
    // The active conversation is read when coverage changes and reapplied in render.
    // Listing it here would cancel this search and stall the timeline window it just opened.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- search closes over a stable registry and changes identity every render
  }, [conversationKey, coverageKey, input.environmentId, needle, plan.othersLimited]);

  const settled = loaded.key === coverageKey;
  const hits = settled
    ? retargetContactChatHits(loaded.hits, input.activeConversationId).map((hit) => ({
        ...hit,
        title: input.titles?.get(hit.conversationId)?.trim() ?? "",
      }))
    : [];
  const status = coverageKey.length === 0 ? "idle" : settled ? loaded.status : "pending";
  return { hits, pending: status === "pending", status };
}
