import { ConversationId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  contactChatCoverageStatus,
  planContactChatSearch,
  planPreviewChatHits,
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
