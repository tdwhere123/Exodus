import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vite-plus/test";
import { ContactsRail } from "./ContactsRail";
import type { BotContact, ContactsRailProps } from "./contactsTypes";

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
    expect(compact).toContain('aria-label="Study');
    expect(compact).toContain('aria-label="Create Room"');
    expect(compact).toContain('aria-label="Create Bot"');
    expect(compact).not.toContain('data-relation="contact-copy"');
    expect(compact).not.toContain('data-relation="contact-group-toggle"');
  });
});
