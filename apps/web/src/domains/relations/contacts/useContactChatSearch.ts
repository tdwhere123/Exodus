import { makeTimelineSearchRequest } from "@exodus/client-runtime/conversation/timeline";
import type { TimelineSearchHit } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useEffect, useState } from "react";

import { readTimelineSearch } from "~/domains/conversation/timeline/timelineQueries";
import { useAtomCommand } from "~/state/use-atom-command";

export interface ContactChatHit {
  readonly id: string;
  readonly conversationId: ConversationId;
  readonly title: string;
  readonly snippet: string;
  readonly bindingId: TimelineSearchHit["bindingId"];
  readonly turnItemId: TimelineSearchHit["turnItemId"];
  readonly roomSeq: number | undefined;
}

const SEARCH_CONVERSATION_LIMIT = 12;
const HITS_PER_CONVERSATION = 3;

export function useContactChatSearch(input: {
  readonly environmentId: EnvironmentId | null;
  readonly query: string;
  readonly conversationIds: readonly ConversationId[];
}): { readonly hits: readonly ContactChatHit[]; readonly pending: boolean } {
  const search = useAtomCommand(readTimelineSearch, { reportFailure: false });
  const needle = input.query.trim();
  const conversationKey = input.conversationIds.slice(0, SEARCH_CONVERSATION_LIMIT).join("\n");
  const searchKey =
    input.environmentId === null || needle.length < 2
      ? ""
      : `${input.environmentId}\n${needle}\n${conversationKey}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly hits: readonly ContactChatHit[];
  }>({ key: "", hits: [] });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads chat hits for the contacts search field
  useEffect(() => {
    if (searchKey.length === 0 || input.environmentId === null) return;
    const environmentId = input.environmentId;
    const controller = new AbortController();
    const targets = conversationKey.length === 0 ? [] : conversationKey.split("\n");
    void Promise.all(
      targets.map(async (conversationId) => {
        const result = await search(
          {
            environmentId,
            input: makeTimelineSearchRequest({
              conversationId: conversationId as ConversationId,
              query: needle,
              limit: HITS_PER_CONVERSATION,
              order: "newest_first",
            }),
          },
          { signal: controller.signal },
        );
        if (result._tag === "Failure") return [];
        return result.value.hits.map((hit) => ({
          id: `${hit.conversationId}:${hit.turnItemId}`,
          conversationId: hit.conversationId,
          title: "",
          snippet: hit.snippet,
          bindingId: hit.bindingId,
          turnItemId: hit.turnItemId,
          roomSeq: hit.roomSeq,
        }));
      }),
    )
      .then((groups) => {
        if (!controller.signal.aborted) {
          setLoaded({ key: searchKey, hits: groups.flat().slice(0, 8) });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key: searchKey, hits: [] });
      });
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- search closes over a stable registry and changes identity every render
  }, [conversationKey, input.environmentId, needle, searchKey]);

  return {
    hits: loaded.key === searchKey ? loaded.hits : [],
    pending: searchKey.length > 0 && loaded.key !== searchKey,
  };
}
