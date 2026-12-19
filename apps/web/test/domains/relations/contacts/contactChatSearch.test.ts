import {
  currentBindingKey,
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { MessageId } from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  Revision,
  RoomId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  enqueuePendingHistoryJump,
  readPendingHistoryJump,
} from "~/domains/conversation/history/historyNavigation";
import { mapDomainProjectionToContacts } from "~/domains/relations/contacts/contactsProjection";
import {
  contactChatCoverageStatus,
  contactChatSearchStatus,
  planContactChatSearch,
  planPreviewChatHits,
  retargetContactChatHits,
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
  it.each([
    ["committed", "  shared text  ", "shared text"],
    ["publishing", "shared text", null],
    ["interrupted", "shared text", null],
    ["deleted", "shared text", null],
    ["committed", "  \n ", null],
  ] as const)("Room preview for %s body %j", (publicationStatus, bodyText, expected) => {
    const roomId = RoomId.make("design");
    const botId = BotId.make("member");
    const conversationId = ConversationId.make("design-chat");
    const messageId = MessageId.make("shared");
    const now = "2026-11-30T10:00:00.000Z";
    const version = EntityVersion.make(1);
    const revision = Revision.make(1);
    const scope = { kind: "room_member", roomId, botId, scopeProjectId: null } as const;
    const bindings = [1, 2].map((generation) => ({
      bindingId: BindingId.make(`binding-${generation}`),
      threadId: ThreadId.make(`thread-${generation}`),
      conversationId,
      botId,
      kind: "room_member" as const,
      generation,
      projectId: null,
      status: "valid" as const,
      invalidationReason: null,
      version,
      createdAt: now,
      updatedAt: now,
    }));
    const domainState: DomainProjectionState = {
      ...emptyDomainProjectionState,
      conversations: {
        [conversationId]: {
          kind: "room",
          conversationId,
          roomId,
          version,
          createdAt: now,
          updatedAt: now,
        },
      },
      rooms: {
        [roomId]: {
          roomId,
          conversationId,
          name: "Design",
          coordinatorBotId: botId,
          projectId: null,
          nextSeq: 2,
          revision,
          createdAt: now,
          updatedAt: now,
        },
      },
      bindings: Object.fromEntries(bindings.map((binding) => [binding.bindingId, binding])),
      currentBindings: {
        [currentBindingKey(scope)]: {
          scope,
          bindingId: bindings[1]!.bindingId,
          version,
          updatedAt: now,
        },
      },
      roomMessages: {
        [messageId]: {
          messageId,
          roomId,
          seq: 1,
          author: { kind: "user" },
          sourceId: SourceId.make("source"),
          revision,
          publicationStatus,
          replyToMessageId: null,
          mentions: [],
          bodyText,
          nativeSource: null,
          createdAt: now,
          updatedAt: now,
        },
      },
    };
    const projected = mapDomainProjectionToContacts({
      domainState,
      threads: bindings.map(({ threadId }) => ({
        id: threadId,
        source: { latestVisibleMessage: { text: `private ${threadId}` } },
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        updatedAt: now,
      })),
    });
    const search = (query: string) =>
      planPreviewChatHits({
        query,
        activeConversationId: conversationId,
        coveredConversationIds: new Set(),
        previews: projected.messagePreviews,
        limit: 8,
      });
    expect(projected.rooms[0]?.latestMessagePreview).toBe(expected);
    expect(search("private")).toEqual([]);
    expect(search("shared").map((hit) => hit.snippet)).toEqual(expected ? [expected] : []);
  });

  it("lists a latest message beside companions when timeline search has not covered it", () => {
    const conversationId = ConversationId.make("conversation-grok");
    const hits = planPreviewChatHits({
      query: "grok",
      activeConversationId: null,
      coveredConversationIds: new Set(),
      previews: new Map([[conversationId, "Asked grok about the layout"]]),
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
        previews: new Map([[conversationId, "走 said hello"]]),
        limit: 8,
      }),
    ).toEqual([]);
  });
});

describe("contactChatCoverageStatus", () => {
  it("marks bounded results when the Host has another page, even below the sidebar limit", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        hasMoreInConversation: true,
        matchedHitCount: 3,
        shownHitCount: 3,
      }),
    ).toBe("limited");
  });

  it("marks incomplete coverage when the shown hits were truncated", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        hasMoreInConversation: false,
        matchedHitCount: 9,
        shownHitCount: 8,
      }),
    ).toBe("limited");
  });

  it("stays ready when every match is shown", () => {
    expect(
      contactChatCoverageStatus({
        failed: false,
        hasMoreInConversation: false,
        matchedHitCount: 8,
        shownHitCount: 8,
      }),
    ).toBe("ready");
  });
});

function chatHit(
  conversationId: ConversationId,
  scope: ContactChatHit["scope"] = "other",
): ContactChatHit {
  return {
    id: `${scope}:${conversationId}`,
    conversationId,
    title: "",
    snippet: `snippet-${conversationId}`,
    bindingId: BindingId.make(`binding-${conversationId}`),
    turnItemId: TurnItemId.make(`turn-${conversationId}`),
    roomSeq: undefined,
    scope,
  };
}

function target(conversationId: ConversationId): ContactChatSearchTarget {
  return { conversationId, scope: "other" };
}

describe("retargetContactChatHits", () => {
  it("keeps every hit and marks the conversation now on screen as current", () => {
    const current = ConversationId.make("conversation-current");
    const other = ConversationId.make("conversation-other");
    const hits = [chatHit(other), chatHit(current)];
    expect(
      retargetContactChatHits(hits, current).map((hit) => [hit.conversationId, hit.scope]),
    ).toEqual([
      [current, "current"],
      [other, "other"],
    ]);
    expect(retargetContactChatHits(hits, null).map((hit) => hit.scope)).toEqual(["other", "other"]);
  });
});

describe("startContactChatSearch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("marks finished search results as limited when a single conversation has more matches", async () => {
    const id = ConversationId.make("conversation-many-matches");
    const updates: ContactChatSearchProgress[] = [];
    startContactChatSearch({
      targets: [target(id)],
      debounceMs: 0,
      concurrency: 1,
      search: async () => ({ failed: false, hits: [chatHit(id)], hasMore: true }),
      onUpdate: (progress) => updates.push(progress),
    });

    const final = await waitForProgress(updates, (progress) => progress.completed === 1);
    expect(final.hits).toHaveLength(1);
    expect(contactChatSearchStatus(final)).toBe("limited");
  });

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

    await vi.advanceTimersByTimeAsync(10);
    expect(updates).toEqual([]);
    await vi.advanceTimersByTimeAsync(40);
    const early = updates.at(-1);
    expect(early?.completed).toBe(fastIds.length);
    expect(early?.total).toBe(fastIds.length + 1);
    expect(early && contactChatSearchStatus(early)).toBe("pending");
    expect(early?.hits.map((hit) => hit.conversationId).sort()).toEqual([...fastIds].sort());
    const published = updates.length;

    first.cancel();
    releaseSlow.resolve();
    await vi.advanceTimersByTimeAsync(20);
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
    await vi.advanceTimersByTimeAsync(20);
    expect(next.at(-1)?.hits.map((hit) => hit.conversationId)).toEqual([newer]);
    expect(
      next.some((progress) => progress.hits.some((hit) => hit.conversationId === slowId)),
    ).toBe(false);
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
    await vi.advanceTimersByTimeAsync(0);
    await twoStarted.promise;
    expect(maxInFlight).toBe(2);
    expect(inFlight).toBe(2);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(20);
  });

  it("keeps the slow current conversation visible after other hits already fill the list", async () => {
    const currentId = ConversationId.make("conversation-current");
    const otherIds = Array.from({ length: 9 }, (_, index) =>
      ConversationId.make(`conversation-other-${index + 1}`),
    );
    const releaseCurrent = Promise.withResolvers<void>();
    const updates: ContactChatSearchProgress[] = [];
    startContactChatSearch({
      targets: [...otherIds.map(target), { conversationId: currentId, scope: "current" }],
      debounceMs: 0,
      concurrency: 4,
      search: async (entry) => {
        if (entry.scope === "current") await releaseCurrent.promise;
        return { failed: false, hits: [chatHit(entry.conversationId, entry.scope)] };
      },
      onUpdate: (progress) => {
        updates.push({ ...progress, hits: [...progress.hits] });
      },
    });

    const crowded = await waitForProgress(
      updates,
      (progress) => progress.completed === otherIds.length,
    );
    expect(crowded.hits).toHaveLength(8);
    expect(crowded.hits.some((hit) => hit.conversationId === currentId)).toBe(false);
    expect(crowded.matchedHitCount).toBe(otherIds.length);

    releaseCurrent.resolve();
    const finished = await waitForProgress(
      updates,
      (progress) => progress.completed === otherIds.length + 1,
    );
    const currentHit = finished.hits.find((hit) => hit.conversationId === currentId);
    expect(finished.hits[0]?.conversationId).toBe(currentId);
    expect(currentHit?.bindingId).toBe(BindingId.make(`binding-${currentId}`));
    expect(currentHit?.turnItemId).toBe(TurnItemId.make(`turn-${currentId}`));

    const environmentId = EnvironmentId.make("env-current-priority");
    enqueuePendingHistoryJump({
      environmentId,
      conversationId: currentId,
      anchor: { bindingId: currentHit!.bindingId, turnItemId: currentHit!.turnItemId },
    });
    expect(readPendingHistoryJump(environmentId, currentId)?.anchor).toEqual({
      bindingId: currentHit!.bindingId,
      turnItemId: currentHit!.turnItemId,
    });
    enqueuePendingHistoryJump(null);
  });
});

async function waitForProgress(
  updates: readonly ContactChatSearchProgress[],
  ready: (progress: ContactChatSearchProgress) => boolean,
): Promise<ContactChatSearchProgress> {
  await vi.runAllTimersAsync();
  const latest = updates.at(-1);
  if (latest && ready(latest)) return latest;
  throw new Error("contact chat search did not publish the expected progress");
}
