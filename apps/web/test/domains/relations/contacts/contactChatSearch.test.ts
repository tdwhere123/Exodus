import { ConversationId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  contactChatCoverageStatus,
  planContactChatSearch,
} from "~/domains/relations/contacts/useContactChatSearch";

const ids = Array.from({ length: 13 }, (_, index) =>
  ConversationId.make(`conversation-${index + 1}`),
);
const active = ids[12]!;

describe("planContactChatSearch", () => {
  it("searches the active conversation even when it is outside the first twelve", () => {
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

  it("keeps a one-character query on the active conversation", () => {
    const plan = planContactChatSearch({
      query: "z",
      conversationIds: ids,
      activeConversationId: active,
    });
    expect(plan.current).toBe(active);
    expect(plan.others).toEqual([]);
  });

  it("marks the remaining conversations when more than twelve others exist", () => {
    const extra = ConversationId.make("conversation-14");
    const plan = planContactChatSearch({
      query: "rollout",
      conversationIds: [...ids, extra],
      activeConversationId: active,
    });
    expect(plan.others).toHaveLength(12);
    expect(plan.others).not.toContain(extra);
    expect(plan.othersLimited).toBe(true);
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
