import type { BotPresenceSummary } from "@exodus/client-runtime/bot";
import {
  BotId,
  ConversationId,
  DeliveryId,
  EntityVersion,
  ThreadId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vite-plus/test";
import { BotPresence, resolveBotMenuActionIds } from "~/domains/relations/contacts/ContactOverlays";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import {
  filterContacts,
  type BotContact,
  type ContactsRailProps,
  type RoomContact,
} from "~/domains/relations/contacts/contactsTypes";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const bot: BotContact = {
  id: "ada",
  displayName: "Ada",
  portraitSrc: "/ada.webp",
  bio: "Research partner",
  chatting: false,
  lifecycle: "ready",
  blockingReason: null,
  unreadCount: 0,
  latestMessagePreview: "Notes are ready",
  running: false,
};
function render(props: Partial<ContactsRailProps> = {}) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ContactsRail
        bots={[bot]}
        rooms={[]}
        mainBotId={null}
        onSelectBot={vi.fn()}
        onSelectRoom={vi.fn()}
        {...props}
      />
    </GTProvider>,
  );
}
describe("Contacts rail", () => {
  it.each([
    ["unready", "Model not ready"],
    ["archived", "Archived"],
  ] as const)("shows a %s lifecycle before all activity", (lifecycleState, hint) => {
    const html = render({
      bots: [
        {
          ...bot,
          lifecycleState,
          blockingReason: "Approve",
          failedReason: "Job failed",
          unreadCount: 3,
          running: true,
        },
      ],
    });
    expect(html).toContain(`data-attention="${lifecycleState}"`);
    expect(html).toContain(hint);
    expect(html).not.toContain("Approve");
  });

  it("shows a failure before unread activity and a result after work finishes", () => {
    const busy = { ...bot, unreadCount: 1, running: true, resultPreview: "Review complete" };
    const failed = render({ bots: [{ ...busy, failedReason: "Indexing failed" }] });
    expect(failed).toContain('data-attention="failed"');
    expect(failed).toContain("Indexing failed");
    expect(failed).not.toContain('data-relation="contact-needs-you-dot"');
    expect(render({ bots: [{ ...busy, unreadCount: 0 }] })).toContain('data-attention="running"');
    expect(render({ bots: [{ ...busy, running: false, unreadCount: 0 }] })).toContain(
      'data-attention="result"',
    );
    expect(render()).toContain('data-attention="idle"');
  });
  it("shows the blocking reason ahead of concurrent unread messages and background work", () => {
    const html = render({
      bots: [
        {
          ...bot,
          blockingReason: "Needs project access",
          failedReason: "Job failed",
          unreadCount: 120,
          running: true,
        },
      ],
    });
    expect(html).toContain('data-attention="needs_you"');
    expect(html).toContain('aria-label="Waiting for you" data-relation="contact-indicator"');
    expect(html).toContain('data-relation="contact-needs-you-icon"');
    expect(html).not.toContain('data-relation="contact-needs-you-dot"');
    expect(html).toContain("Needs project access");
    expect(html).not.toContain("99+");
    expect(html).not.toContain("Notes are ready");
  });
  it("keeps the real message preview for unread and count-free progress for background work", () => {
    const unread = render({
      bots: [{ ...bot, unreadCount: 120, running: true, runningPreview: "Reviewing diff…" }],
    });
    expect(unread).toContain('data-attention="unread"');
    expect(unread).toContain("Notes are ready");
    expect(unread).toContain("99+");
    expect(unread).not.toContain("Reviewing diff");
    const running = render({
      bots: [{ ...bot, unreadCount: null, running: true, runningPreview: "Reviewing diff…" }],
    });
    expect(running).toContain('data-attention="running"');
    expect(running).toContain("Reviewing diff…");
    expect(running).not.toContain("unread messages");
  });
  it("pins Main before persistent Bots and retains labeled contacts and creation controls in the compact rail", () => {
    const props = {
      mainBotId: "mira",
      bots: [bot, { ...bot, id: "mira", displayName: "Mira", lifecycle: "unready" as const }],
      rooms: [{ ...bot, id: "study", displayName: "Study", members: [bot], coordinatorId: bot.id }],
      onCreateBot: vi.fn(),
      onCreateRoom: vi.fn(),
    };
    const full = render(props);
    expect(full.indexOf(">Mira<")).toBeLessThan(full.indexOf(">Ada<"));
    expect(full).toContain("Model not ready");
    expect(full).toContain('data-slot="room-coordinator-mark"');
    const compact = render({ ...props, collapsed: true });
    expect(compact).toContain('data-collapsed="true"');
    expect(compact).toContain('aria-label="Study');
    expect(compact).toContain('aria-label="Create Room"');
    expect(compact).toContain('aria-label="Create Bot"');
    expect(compact).toContain('data-relation="contact-copy" aria-hidden="true"');
    expect(compact).toContain('data-relation="contact-group-header" aria-hidden="true"');
    expect(compact).toContain('data-relation="contacts-search" aria-hidden="true"');
  });

  it("never renders the hover contact-inspect button and frames portraits with optical PortraitStage", () => {
    const html = render({
      bots: [{ ...bot, opticalCenter: { x: 50, y: 18 } }],
      rooms: [{ ...bot, id: "study", displayName: "Study", members: [bot], coordinatorId: bot.id }],
      onOpenCompanion: vi.fn(),
      onOpenRoomCompanion: vi.fn(),
    });
    expect(html).not.toContain('data-relation="contact-inspect"');
    expect(html).not.toContain("Open companion for");
    expect(html).toContain('data-slot="portrait-stage"');
    expect(html).toContain('data-shape="open"');
    expect(html).toContain("width:32px;height:32px");
    expect(render({ collapsed: true })).toContain("width:24px;height:24px");
    expect(html).toContain("object-position:50% 18%");
    expect(html).toContain('data-shape="soft-round"');
    expect(html).toContain('data-slot="expandable-search"');
  });

  it("filters bots and rooms case-insensitively and renders a calm empty search state", () => {
    const ren: BotContact = {
      ...bot,
      id: "ren",
      displayName: "Ren",
      bio: "Systems architect",
      latestMessagePreview: "Checked the worktree",
    };
    const room: RoomContact = {
      id: "review",
      displayName: "Design Review",
      members: [bot, ren],
      coordinatorId: "ada",
      blockingReason: null,
      unreadCount: 0,
      latestMessagePreview: "Token contrast pass",
      running: false,
    };

    expect(filterContacts([bot, ren], [room], "ARCHITECT").bots.map((item) => item.id)).toEqual([
      "ren",
    ]);
    expect(filterContacts([bot, ren], [room], "worktree").bots.map((item) => item.id)).toEqual([
      "ren",
    ]);
    expect(filterContacts([bot, ren], [room], "ren").rooms.map((item) => item.id)).toEqual([
      "review",
    ]);
    expect(filterContacts([bot, ren], [room], "contrast").rooms.map((item) => item.id)).toEqual([
      "review",
    ]);

    const matchedHtml = render({ bots: [bot, ren], rooms: [room], searchQuery: "systems" });
    expect(matchedHtml).toContain("Ren");
    expect(matchedHtml).not.toContain(">Ada<");
    expect(matchedHtml).not.toContain("No matching neighbors, rooms, or conversations");

    const emptyHtml = render({ bots: [bot, ren], rooms: [room], searchQuery: "nonexistent" });
    expect(emptyHtml).toContain("No matching neighbors, rooms, or conversations");
    expect(emptyHtml).not.toContain("No neighbors yet");
    expect(emptyHtml).not.toContain("No rooms yet");
  });

  it("separates archived bots under a quiet collapsible toggle and preserves the footer slot", () => {
    const archived: BotContact = {
      ...bot,
      id: "old",
      displayName: "ArchiveBot",
      lifecycle: "archived",
      lifecycleState: "archived",
    };
    const html = render({
      bots: [bot, archived],
      footerSlot: <button type="button">Settings</button>,
    });

    expect(html).toContain('data-relation="contact-archived-toggle"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Archived (1)");
    expect(html).not.toContain('data-attention="archived"');
    expect(html).toContain('data-relation="contacts-footer"');
    expect(html).toContain("Settings");

    const searchedArchived = render({
      bots: [bot, archived],
      searchQuery: "ArchiveBot",
    });
    expect(searchedArchived).toContain('data-attention="archived"');
    expect(searchedArchived).toContain("ArchiveBot");
  });

  it("exposes right-click context menu actions per bot lifecycle without adding hover inspect buttons", () => {
    const handlers = {
      onRenameBot: vi.fn(),
      onOpenCompanion: vi.fn(),
      onOpenConfig: vi.fn(),
      onOpenPersona: vi.fn(),
      onArchiveBot: vi.fn(),
      onRestoreBot: vi.fn(),
      onDeleteBot: vi.fn(),
    };
    expect(resolveBotMenuActionIds(bot, handlers)).toEqual([
      "rename",
      "companion",
      "config",
      "persona",
      "archive",
      "delete",
    ]);
    expect(
      resolveBotMenuActionIds(
        { ...bot, lifecycle: "archived", lifecycleState: "archived" },
        handlers,
      ),
    ).toEqual(["rename", "companion", "config", "persona", "restore", "delete"]);
    expect(
      resolveBotMenuActionIds(
        { ...bot, lifecycle: "deleting", lifecycleState: "deleting" },
        handlers,
      ),
    ).toEqual(["rename", "companion", "config", "persona"]);

    const html = render({ bots: [bot], ...handlers });
    expect(html).not.toContain('data-relation="contact-inspect"');
  });

  it("renders all 6 independent presence dimensions and clickable jump targets in the hover breakdown", () => {
    const botId = BotId.make("ada");
    const convId = ConversationId.make("conv-ada");
    const threadId = ThreadId.make("thread-ada");
    const workId = WorkItemId.make("work-ada");
    const deliveryId = DeliveryId.make("delivery-ada");
    const presence: BotPresenceSummary = {
      bot: {
        botId,
        name: "Ada",
        avatar: null,
        identityColor: "ember",
        defaultModel: null,
        lifecycle: "active",
        deletionBarrierAt: null,
        isMain: false,
        version: EntityVersion.make(1),
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
      },
      mainConversation: {
        state: "active",
        conversationId: convId,
        threadId,
        projectId: null,
        isRunning: true,
        queuedCount: 2,
        pausedQueueCount: 2,
        isPausedQueue: true,
        resourceWaitReason: null,
      },
      primaryHint: { kind: "pending_attention", count: 1 },
      dimensions: {
        conversation: {
          state: "active",
          conversationId: convId,
          threadId,
          projectId: null,
          isRunning: true,
          queuedCount: 2,
          pausedQueueCount: 2,
          isPausedQueue: true,
          resourceWaitReason: null,
        },
        backgroundWork: {
          openCount: 0,
          runningCount: 1,
          waitingCount: 1,
          waitingApprovalCount: 1,
          failedCount: 0,
          unknownOutcomeCount: 0,
          inProgress: true,
          hasFailure: false,
        },
        pendingAttention: {
          count: 1,
          hasPending: true,
          items: [
            {
              id: "att-1",
              kind: "project_grant_required",
              botId,
              projectId: null,
              workItemId: workId,
              ruleId: null,
              threadId: null,
              waitingReason: "project_grant_approval",
              title: "Grant access to Exodus",
              detail: null,
              occurredAt: "2026-11-30T10:00:00.000Z",
              target: { kind: "background-work", filter: { workItemId: workId } },
            },
          ],
        },
        newOutcomes: {
          count: 1,
          hasNew: true,
          deliveryIds: [deliveryId],
          workItemIds: [workId],
        },
        unread: { status: "unknown" },
        lifecycle: {
          state: "active",
          isAnomaly: false,
          deletionBarrierAt: null,
          modelReadiness: {
            botId,
            status: "ready",
            model: { instanceId: "pi:default" as never, model: "sonnet", effort: null },
            reason: null,
          },
          hasModelWarning: false,
        },
      },
      jumpTargets: [
        {
          kind: "pending_attention",
          attentionItemId: "att-1",
          conversationId: convId,
          workItemId: workId,
          target: { kind: "background-work", filter: { workItemId: workId } },
        },
        { kind: "paused_queue", conversationId: convId, threadId, pausedCount: 2 },
        { kind: "new_outcome", deliveryId, workItemId: workId },
      ],
    };

    const html = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <BotPresence bot={{ ...bot, presence }} onJump={vi.fn()} />
      </GTProvider>,
    );

    expect(html).toContain('data-dimension="conversation"');
    expect(html).toContain("Replying");
    expect(html).toContain("Queue paused (2)");
    expect(html).toContain('data-dimension="backgroundWork"');
    expect(html).toContain("1 running · 1 awaiting approval");
    expect(html).toContain('data-dimension="pendingAttention"');
    expect(html).toContain("Grant access to Exodus");
    expect(html).toContain('data-dimension="newOutcomes"');
    expect(html).toContain("1 new");
    expect(html).toContain('data-dimension="unread"');
    expect(html).toContain("Unknown");
    expect(html).toContain('data-dimension="lifecycle"');
    expect(html).toContain("Ready");
    expect(html).toContain('data-jump-kind="pending_attention"');
    expect(html).toContain('data-jump-kind="paused_queue"');
    expect(html).toContain('data-jump-kind="new_outcome"');
  });
});
