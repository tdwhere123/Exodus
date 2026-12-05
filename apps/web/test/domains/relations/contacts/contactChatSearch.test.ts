import { BindingId, ConversationId, TurnItemId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  contactChatCoverageStatus,
  contactChatSearchStatus,
  planContactChatSearch,
  planPreviewChatHits,
  startContactChatSearch,
  type ContactChatHit,
  type ContactChatSearchProgress,
  type ContactChatSearchTarget,
} from "~/domains/relations/contacts/useContactChatSearch";

const ids = Array.from({ length: 13 }, (_, index) =>
  ConversationId.make(`conversation-${index + 1}`),
);
const active = ids[12]!;

describe("planContactChatSearch", () => {
  it("searches the active conversation and every other conversation", () => {
    const plan = planContactChatSearch({
      query: "rollout",
      conversationIds: ids,
      activeConversationId: active,
    });
    expect(plan.current).toBe(active);
    expect(plan.others).toHaveLength(12);
    expect(plan.others).not.toContain(active);
    expect(plan.othersLimited).toBe(false);
  });

  it("searches every other conversation for a one-character name", () => {
    const plan = planContactChatSearch({
      query: "走",
      conversationIds: ids,
      activeConversationId: active,
    });
    expect(plan.current).toBe(active);
    expect(plan.others).toEqual(ids.filter((id) => id !== active));
    expect(plan.othersLimited).toBe(false);
  });

  it("searches every other conversation for a longer word", () => {
    const extra = ConversationId.make("conversation-14");
    const plan = planContactChatSearch({
      query: "grok",
      conversationIds: [...ids, extra],
      activeConversationId: active,
    });
    expect(plan.others).toHaveLength(13);
    expect(plan.others).toContain(extra);
    expect(plan.othersLimited).toBe(false);
  });
});

describe("planPreviewChatHits", () => {
  it("lists a latest message beside companions when timeline search has not covered it", () => {
    const conversationId = ConversationId.make("conversation-grok");
    const hits = planPreviewChatHits({
      query: "grok",
      activeConversationId: null,
      coveredConversationIds: new Set(),
      previews: { [conversationId]: "Asked grok about the layout" },
      limit: 8,
    });
    expect(hits).toEqual([
      {
        id: `preview:${conversationId}`,
        conversationId,
        snippet: "Asked grok about the layout",
        scope: "other",
      },
    ]);
  });

  it("does not repeat a conversation the timeline search already returned", () => {
    const conversationId = ConversationId.make("conversation-grok");
    expect(
      planPreviewChatHits({
        query: "走",
        activeConversationId: conversationId,
        coveredConversationIds: new Set([conversationId]),
        previews: { [conversationId]: "走 said hello" },
        limit: 8,
      }),
    ).toEqual([]);
  });
});

describe("contactChatCoverageStatus", () => {
  it("marks incomplete coverage when hits exist but other conversations were skipped", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        othersLimited: true,
        matchedHitCount: 3,
        shownHitCount: 3,
      }),
    ).toBe("limited");
  });

  it("marks incomplete coverage when the shown hits were truncated", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        othersLimited: false,
        matchedHitCount: 9,
        shownHitCount: 8,
      }),
    ).toBe("limited");
  });

  it("stays ready when every match is shown", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        othersLimited: false,
        matchedHitCount: 8,
        shownHitCount: 8,
      }),
    ).toBe("ready");
  });
});

function chatHit(conversationId: ConversationId): ContactChatHit {
  return {
    id: conversationId,
    conversationId,
    title: "",
    snippet: `snippet-${conversationId}`,
    bindingId: BindingId.make(`binding-${conversationId}`),
    turnItemId: TurnItemId.make(`turn-${conversationId}`),
    roomSeq: undefined,
    scope: "other",
  };
}

function target(conversationId: ConversationId): ContactChatSearchTarget {
  return { conversationId, scope: "other" };
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("startContactChatSearch", () => {
  it("publishes finished conversations before a slow one, and a cancelled query cannot overwrite the next", async () => {
    const slowId = ConversationId.make("conversation-slow");
    const fastIds = Array.from({ length: 6 }, (_, index) =>
      ConversationId.make(`conversation-fast-${index + 1}`),
    );
    const releaseSlow = Promise.withResolvers<void>();
    const updates: ContactChatSearchProgress[] = [];
    const first = startContactChatSearch({
      targets: [...fastIds.map(target), target(slowId)],
      debounceMs: 30,
      concurrency: 3,
      search: async (entry) => {
        if (entry.conversationId === slowId) await releaseSlow.promise;
        return { failed: false, hits: [chatHit(entry.conversationId)] };
      },
      onUpdate: (progress) => {
        updates.push({ ...progress, hits: [...progress.hits] });
      },
    });

    await wait(10);
    expect(updates).toEqual([]);
    await wait(40);
    const early = updates.at(-1);
    expect(early?.completed).toBe(fastIds.length);
    expect(early?.total).toBe(fastIds.length + 1);
    expect(early && contactChatSearchStatus(early)).toBe("limited");
    expect(early?.hits.map((hit) => hit.conversationId).sort()).toEqual([...fastIds].sort());
    const published = updates.length;

    first.cancel();
    releaseSlow.resolve();
    await wait(20);
    expect(updates).toHaveLength(published);

    const next: ContactChatSearchProgress[] = [];
    const newer = ConversationId.make("conversation-newer");
    startContactChatSearch({
      targets: [target(newer)],
      debounceMs: 0,
      concurrency: 1,
      search: async (entry) => ({ failed: false, hits: [chatHit(entry.conversationId)] }),
      onUpdate: (progress) => {
        next.push({ ...progress, hits: [...progress.hits] });
      },
    });
    await wait(20);
    expect(next.at(-1)?.hits.map((hit) => hit.conversationId)).toEqual([newer]);
    expect(next.some((progress) => progress.hits.some((hit) => hit.conversationId === slowId))).toBe(
      false,
    );
    expect(updates).toHaveLength(published);
  });

  it("keeps at most the requested number of conversation searches in flight", async () => {
    const gate = Promise.withResolvers<void>();
    let inFlight = 0;
    let maxInFlight = 0;
    const twoStarted = Promise.withResolvers<void>();
    startContactChatSearch({
      targets: Array.from({ length: 6 }, (_, index) =>
        target(ConversationId.make(`conversation-lane-${index + 1}`)),
      ),
      debounceMs: 0,
      concurrency: 2,
      search: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        if (inFlight === 2) twoStarted.resolve();
        await gate.promise;
        inFlight -= 1;
        return { failed: false, hits: [] };
      },
      onUpdate: () => undefined,
    });
    await twoStarted.promise;
    expect(maxInFlight).toBe(2);
    expect(inFlight).toBe(2);
    gate.resolve();
    await wait(20);
  });
});
