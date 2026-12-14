import "~/index.css";
import { EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  readConversationSearchFocusRequest,
  requestConversationSearchFocus,
  subscribeConversationSearch,
} from "~/domains/conversation/history/historyNavigation";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import type { ContactsViewProps } from "~/domains/relations/contacts/ContactsView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { useAttentionController } from "~/domains/work/attention/useAttentionController";
import { CompactNavigation } from "~/shell/CompactNavigation";
import { ConnectedContactsWorkspace } from "~/shell/ConnectedContactsWorkspace";
import { WorkspaceContactActions } from "~/shell/workspace/WorkspaceCreationDialogs";
import { openWorkspaceInboxTarget } from "~/shell/workspace/useExodusWorkspaceActions";
import {
  domainWithGrant,
  domainWithRunningAndPublishedWork,
  emptyObservation,
  grantRequest,
} from "../domains/work/attention/attentionFixtures";
import { act, render } from "../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });
const environmentId = EnvironmentId.make("directory");
vi.mock("~/environments/environments", async () => {
  const { Atom } = await import("effect/reactivity");
  const absentPresentation = Atom.make(null);
  return {
    environmentPresentations: { presentationAtom: () => absentPresentation },
    usePrimaryEnvironmentId: () => environmentId,
    // The directory fixture intentionally has no registered Host/archive connection.
    useEnvironment: () => undefined,
  };
});
vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => RequestId.make("inbox-decision"),
}));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));
vi.mock("~/domains/relations/bot-config/ConnectedBotConfigModal", () => ({
  ConnectedBotConfigModal: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceBotAutomations", () => ({
  WorkspaceBotAutomations: () => null,
}));
vi.mock("~/shell/workspace/WorkspaceCreationDialogs", async () => ({
  WorkspaceContactActions: (await import("react")).createContext(null),
  WorkspaceCreationDialogs: () => null,
}));
vi.mock("~/shell/workspace/useExodusWorkspaceActions", () => ({
  focusWorkspaceConversation: vi.fn(),
  openWorkspaceInboxTarget: vi.fn(),
}));
vi.mock("~/shell/workspace/workspaceViewPool", () => ({ openWorkspaceResource: vi.fn() }));
vi.mock("~/domains/relations/contacts/ContactsView", () => ({
  default: function Contacts({ collapsed = false, onRevealSearch }: ContactsViewProps) {
    const [initialRequest] = useState(readConversationSearchFocusRequest);
    const request = useSyncExternalStore(
      subscribeConversationSearch,
      readConversationSearchFocusRequest,
    );
    return (
      <ContactsRail
        bots={[]}
        rooms={[]}
        mainBotId={null}
        collapsed={collapsed}
        searchFocusRequest={request - initialRequest}
        {...(onRevealSearch && { onRevealSearch })}
        onSelectBot={vi.fn()}
        onSelectRoom={vi.fn()}
      />
    );
  },
}));

function Directory({ expanded = true }: { readonly expanded?: boolean }) {
  const [drawer, setDrawer] = useState(expanded);
  const [open, setOpen] = useState(false);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" style={{ display: "flex", width: drawer ? 248 : 54, height: 570 }}>
        <WorkspaceContactActions
          value={{
            onCreate: vi.fn(),
            onOpenBotCompanion: vi.fn(),
            onOpenRoomCompanion: vi.fn(),
            onOpenRoomConfig: vi.fn(),
            inbox: { open, onOpenChange: setOpen },
          }}
        >
          <CompactNavigation
            value={{
              hideRail: false,
              open: drawer,
              show: () => setDrawer(true),
              close: () => setDrawer(false),
              toggle: () => setDrawer(!drawer),
            }}
          >
            <ConnectedContactsWorkspace
              resource={{ kind: "contacts" }}
              container="navigation"
              visible
            />
          </CompactNavigation>
        </WorkspaceContactActions>
      </div>
    </GTProvider>
  );
}

const listeners = new Set<() => void>();
let snapshot: ReturnType<typeof useAttentionController>;
vi.mocked(useAttentionController).mockImplementation(function useAttentionSnapshot() {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => {
        listeners.delete(listen);
      };
    },
    () => snapshot,
  );
});

function project(pending: boolean, dispatch = vi.fn(async () => true)) {
  const projection = projectAttention({
    domainState: {
      ...domainWithRunningAndPublishedWork,
      ...(pending && { projectGrantRequests: domainWithGrant.projectGrantRequests }),
    },
    observationState: emptyObservation,
  });
  snapshot = {
    environmentId,
    projection,
    status: "ready",
    dispatch,
  };
  for (const listen of listeners) listen();
  return projection;
}

it("gives expanded search the entire toolbar and counts only pending decisions", async () => {
  project(true);
  await using screen = await render(<Directory />, { router: false });
  const inbox = screen.getByRole("button", { name: "Inbox, 1 waiting for you" });
  const search = screen.getByRole("button", { name: "Search neighbors, rooms, and conversations" });
  const trigger = inbox.element();
  expect(trigger.querySelector("sup")?.textContent).toBe("1");
  expect(trigger.getBoundingClientRect().top).toBe(search.element().getBoundingClientRect().top);
  await search.click();
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
  expect(trigger.checkVisibility()).toBe(false);
  await userEvent.keyboard("{Escape}");
  await expect.element(inbox).toBeVisible();
  await inbox.click();
  await expect.element(screen.getByRole("button", { name: "Close inbox" })).toHaveFocus();
  await act(requestConversationSearchFocus);
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await act(() => {
    project(false);
  });
  expect(screen.container.querySelector('[data-slot="navigation-inbox-toggle"] sup')).toBeNull();
  await expect.element(screen.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();
});

it("opens details from the portrait rail and waits for the authoritative decision update", async () => {
  const receipt = Promise.withResolvers<boolean>();
  const dispatch = vi.fn(() => receipt.promise);
  const projection = project(true, dispatch);
  await using screen = await render(<Directory expanded={false} />, { router: false });
  await screen.getByRole("button", { name: "Inbox, 1 waiting for you" }).click();
  const row = projection.card.pendingItems[0]!;
  const message = screen.getByRole("button", { name: "View approval", exact: true });
  expect(screen.container.querySelector("[data-inbox-pending-summary]")?.textContent).toBe(
    row.summary,
  );
  await message.click();
  const details = page.getByRole("dialog", { name: row.summary });
  await expect.element(details).toBeVisible();
  expect(details.element().textContent).toContain("Project " + grantRequest.projectId);
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  await expect.element(details, { timeout: 2000 }).not.toBeInTheDocument();
  await expect.element(message, { timeout: 2000 }).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();

  await message.click();
  const approve = details.getByRole("button", { name: "Approve", exact: true });
  await approve.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      channel: "exodus",
      envelope: expect.objectContaining({
        command: "access.approveProjectGrantRequest",
        payload: { requestId: grantRequest.requestId, expectedVersion: grantRequest.version },
      }),
    }),
  );
  await expect.element(approve).toBeDisabled();
  await act(() => receipt.resolve(true));
  await expect.element(message).toBeVisible();
  await expect.element(approve).toBeDisabled();
  await act(() => {
    project(false, dispatch);
  });
  await expect.element(message).not.toBeInTheDocument();
  screen.getByRole("button", { name: "View all activity" }).element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Inbox", exact: true })).toHaveFocus();
});

it("keeps the inbox open on failed navigation and closes the drawer after opening a source", async () => {
  const projection = project(true);
  vi.mocked(openWorkspaceInboxTarget).mockReturnValueOnce(false).mockReturnValueOnce(true);
  await using screen = await render(<Directory />, { router: false });
  await screen.getByRole("button", { name: "Inbox, 1 waiting for you" }).click();
  const row = projection.card.pendingItems[0]!;
  await screen.getByRole("button", { name: "View approval", exact: true }).click();
  const source = page.getByRole("button", { name: "Go to source" });
  await source.click();
  expect(openWorkspaceInboxTarget).toHaveBeenCalledWith(row.item.target);
  await expect.element(source).toBeVisible();
  await source.click();
  await expect.element(screen.getByRole("navigation")).toHaveAttribute("data-collapsed", "true");
  await expect
    .element(screen.getByRole("button", { name: "Inbox, 1 waiting for you" }))
    .toBeVisible();
});
