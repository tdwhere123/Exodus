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

export function contactChatCoverageStatus(input: {
  readonly failed: boolean;
  readonly othersLimited: boolean;
  readonly matchedHitCount: number;
  readonly shownHitCount: number;
}): "error" | "limited" | "ready" {
  if (input.failed) return "error";
  if (input.othersLimited || input.matchedHitCount > input.shownHitCount) return "limited";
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
  const currentKey = plan.current ?? "";
  const otherKey = plan.others.join("\n");
  const searchKey =
    input.environmentId === null || (plan.current === null && plan.others.length === 0)
      ? ""
      : `${input.environmentId}\n${needle}\n${currentKey}\n${otherKey}\n${plan.othersLimited ? "limited" : "full"}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly hits: readonly ContactChatHit[];
    readonly status: Exclude<ContactChatSearchStatus, "idle" | "pending">;
  }>({ key: "", hits: [], status: "ready" });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads chat hits for the contacts search field
  useEffect(() => {
    if (searchKey.length === 0 || input.environmentId === null) return;
    const environmentId = input.environmentId;
    const controller = new AbortController();
    const current = currentKey.length === 0 ? null : (currentKey as ConversationId);
    const others = otherKey.length === 0 ? [] : otherKey.split("\n");
    const targets = [
      ...(current === null ? [] : [{ conversationId: current, scope: "current" as const }]),
      ...others.map((conversationId) => ({
        conversationId: conversationId as ConversationId,
        scope: "other" as const,
      })),
    ];
    const othersLimited = plan.othersLimited;
    void Promise.all(
      targets.map(async (target) => {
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
            { signal: controller.signal },
          );
          if (result._tag === "Failure") return { failed: true as const, hits: [] };
          return {
            failed: false as const,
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
      }),
    )
      .then((groups) => {
        if (controller.signal.aborted) return;
        const failed = groups.some((group) => group.failed);
        const matched = groups.flatMap((group) => group.hits);
        const hits = matched.slice(0, SHOWN_HIT_LIMIT);
        setLoaded({
          key: searchKey,
          hits,
          status: contactChatCoverageStatus({
            failed,
            othersLimited,
            matchedHitCount: matched.length,
            shownHitCount: hits.length,
          }),
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key: searchKey, hits: [], status: "error" });
      });
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- search closes over a stable registry and changes identity every render
  }, [currentKey, input.environmentId, needle, otherKey, plan.othersLimited, searchKey]);

  const settled = loaded.key === searchKey;
  const hits = settled
    ? loaded.hits.map((hit) => ({
        ...hit,
        title: input.titles?.get(hit.conversationId)?.trim() ?? "",
      }))
    : [];
  return {
    hits,
    pending: searchKey.length > 0 && !settled,
    status: searchKey.length === 0 ? "idle" : settled ? loaded.status : "pending",
  };
}
