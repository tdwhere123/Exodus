import {
  BindingId,
  ConversationId,
  EnvironmentId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ConversationSearchBar } from "~/domains/conversation/history/ConversationSearchBar";
import {
  enqueuePendingHistoryJump,
  readConversationSearchFocusRequest,
  subscribeConversationSearch,
} from "~/domains/conversation/history/historyNavigation";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import type { BotContact } from "~/domains/relations/contacts/contactsTypes";
import { usePendingWorkspaceHistoryJump } from "~/shell/workspace/historyWorkspaceNavigation";

import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const searchLabel = "Search neighbors, rooms, and conversations";
const environmentId = EnvironmentId.make("env-collapsed-search");
const conversationId = ConversationId.make("conversation-collapsed-search");
const bindingId = BindingId.make("binding-collapsed-search");
const turnItemId = TurnItemId.make("turn-collapsed-search");

const bots: readonly BotContact[] = [
  {
    id: "zou",
    displayName: "走",
    portraitSrc: "/zou.webp",
    bio: "Field notes",
    chatting: false,
    lifecycle: "ready",
    blockingReason: null,
    unreadCount: 0,
    latestMessagePreview: "A short note",
    running: false,
  },
  {
    id: "mira",
    displayName: "Mira",
    portraitSrc: "/mira.webp",
    bio: "Editorial partner",
    chatting: false,
    lifecycle: "ready",
    blockingReason: null,
    unreadCount: 0,
    latestMessagePreview: "Draft notes are updated",
    running: false,
  },
];

function VisibleAnchor() {
  const scrollerRef = useRef<HTMLDivElement>(null);
  usePendingWorkspaceHistoryJump({
    environmentId,
    conversationId,
    visible: true,
    controls: {
      canOpenAnchor: true,
      // Already loaded, but below the viewport. Clicking the hit must still navigate.
      items: [{ bindingId, turnItemId }],
      openAnchor: (target) => {
        if (!("turnItemId" in target)) return;
        const node = scrollerRef.current?.querySelector<HTMLElement>(
          `[data-turn-item="${target.turnItemId}"]`,
        );
        node?.scrollIntoView({ block: "center", behavior: "instant" });
        node?.setAttribute("data-anchored", "true");
      },
    },
  });
  return (
    <div ref={scrollerRef} data-testid="anchor-viewport" style={{ height: 140, overflow: "auto" }}>
      <div style={{ height: 900 }} />
      <p data-turn-item={turnItemId}>走了很远</p>
    </div>
  );
}

function CollapsedSearchPath() {
  const [collapsed, setCollapsed] = useState(true);
  const [initialFocusRequest] = useState(readConversationSearchFocusRequest);
  const focusRequest = useSyncExternalStore(
    subscribeConversationSearch,
    readConversationSearchFocusRequest,
    readConversationSearchFocusRequest,
  );
  return (
    <>
      <ConversationSearchBar
        conversationId={conversationId}
        loadedItems={[]}
        enableKeyboardShortcut
      />
      <ContactsRail
        bots={bots}
        rooms={[]}
        mainBotId={null}
        collapsed={collapsed}
        searchFocusRequest={focusRequest - initialFocusRequest}
        onRevealSearch={() => setCollapsed(false)}
        onSelectBot={() => undefined}
        onSelectRoom={() => undefined}
        chatHits={[
          {
            id: "hit-zou",
            title: "走",
            snippet: "走了很远",
            scope: "other",
          },
        ]}
        chatSearchStatus="ready"
        onSelectChatHit={() => {
          enqueuePendingHistoryJump({
            environmentId,
            conversationId,
            intent: "search-result",
            anchor: { bindingId, turnItemId },
          });
        }}
      />
      <VisibleAnchor />
    </>
  );
}

it("opens the collapsed rail from Ctrl+F, searches one character, and lands on the history anchor", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CollapsedSearchPath />
      <ConversationSearchBar conversationId={ConversationId.make("second-pane")} loadedItems={[]} />
    </GTProvider>,
    { router: false },
  );

  const rail = screen.container.querySelector('[data-relation="contacts-rail"]');
  expect(rail?.getAttribute("data-collapsed")).toBe("true");
  expect(screen.container.querySelector("[data-chat-hit]")).toBeNull();

  const viewport = screen.container.querySelector<HTMLElement>("[data-testid=anchor-viewport]");
  const anchor = viewport?.querySelector<HTMLElement>(`[data-turn-item="${turnItemId}"]`);
  expect(viewport).not.toBeNull();
  expect(anchor).not.toBeNull();
  expect(anchor!.getBoundingClientRect().top).toBeGreaterThan(
    viewport!.getBoundingClientRect().bottom,
  );

  const requests = readConversationSearchFocusRequest();
  await userEvent.keyboard("{Control>}f{/Control}");
  expect(readConversationSearchFocusRequest()).toBe(requests + 1);
  expect(rail?.getAttribute("data-collapsed")).toBe("false");
  await expect
    .poll(() => document.activeElement?.getAttribute("aria-label"))
    .toBe("Search neighbors, rooms, and conversations");

  await userEvent.keyboard("走");
  expect(screen.container.textContent).toContain("走");
  expect(screen.container.textContent).not.toContain("Mira");
  const hit = screen.container.querySelector<HTMLButtonElement>("[data-chat-hit]");
  expect(hit?.textContent).toContain("走了很远");

  await userEvent.click(hit!);
  expect(anchor?.getAttribute("data-anchored")).toBe("true");
  const viewRect = viewport!.getBoundingClientRect();
  const anchorRect = anchor!.getBoundingClientRect();
  expect(anchorRect.top).toBeGreaterThanOrEqual(viewRect.top - 1);
  expect(anchorRect.bottom).toBeLessThanOrEqual(viewRect.bottom + 1);

  await screen.getByRole("searchbox").click();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("button", { name: "Search neighbors, rooms, and conversations" }))
    .toHaveFocus();
  await userEvent.keyboard("{Control>}f{/Control}");
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
});

it("offers one clickable search control in the compact rail without a hidden tab stop", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CollapsedSearchPath />
    </GTProvider>,
    { router: false },
  );
  const launcher = screen.getByRole("button", { name: searchLabel });
  await expect.element(launcher).toBeVisible();
  expect(
    screen.container.querySelector('[data-relation="contacts-search"]')?.hasAttribute("inert"),
  ).toBe(true);
  await userEvent.click(launcher);
  await expect.element(screen.getByRole("searchbox", { name: searchLabel })).toHaveFocus();
  await expect
    .element(screen.getByRole("searchbox", { name: searchLabel }))
    .toHaveAttribute("placeholder", "Search");
});
