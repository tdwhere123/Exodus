import "~/index.css";
import { InboxNotificationArchiveEntry } from "@exodus/contracts/observation";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { InboxCard } from "~/domains/work/inbox/InboxCard";
import {
  InboxNotificationArchiveArea,
  type ObservedNotification,
} from "~/domains/work/inbox/InboxNotificationArchiveArea";
import { InboxNotificationCard } from "~/domains/work/inbox/InboxNotificationCard";
import { FloatingDetailsCard } from "~/ui/overlays/FloatingDetailsCard";
import { act, render } from "../../../render";

const archived = vi.hoisted(() => ({ entries: [] as InboxNotificationArchiveEntry[] }));
vi.mock("~/domains/work/inbox/inboxArchiveController", () => ({
  useArchivedInboxNotifications: () => ({
    entries: archived.entries,
    nextCursor: null,
    status: "ready",
    retry: vi.fn(),
  }),
}));

const environmentId = EnvironmentId.make("local:exodus");
const stamp = "2026-12-14T03:56:00.000Z";
const decode = Schema.decodeUnknownSync(InboxNotificationArchiveEntry);

function entry(number: number, alreadyArchived = false) {
  return decode({
    target: {
      deliveryId: "delivery:" + number,
      eventId: "event:" + number,
      sourceRef: { sourceId: "source:" + number, revision: 2 },
      collectionGeneration: 5,
    },
    subscriptionId: "subscription:calendar",
    version: alreadyArchived ? 1 : null,
    archivedAt: alreadyArchived ? stamp : null,
    summaryTitle: "Notification " + number,
    occurredAt: stamp,
  });
}

function notice(number: number): ObservedNotification {
  return {
    archive: entry(number),
    source: { kind: "environment", scope: "calendar-test", label: "Calendar" },
    activity: {
      id: "obs-notification:delivery:" + number,
      summary: "Notification " + number,
      sourceLabel: "Calendar",
      timestampLabel: stamp,
    },
  };
}

it("keeps the real second cards in the collapsed deck and queues arrivals while the reader is focused", async () => {
  const save = vi.fn(async () => "ok" as const);
  const open = vi.fn(async () => true);
  const view = (ids: number[]) => (
    <InboxNotificationArchiveArea
      environmentId={environmentId}
      generation={1}
      notifications={ids.map(notice)}
      save={save}
      onOpen={open}
    />
  );
  await using screen = await render(view([3, 2, 1]));
  const node = screen.container.querySelectorAll("[data-inbox-notice]")[1];
  expect(node?.getAttribute("aria-hidden")).toBe("true");
  expect(node?.hasAttribute("inert")).toBe(true);
  expect(
    screen.getByRole("button", { name: "Expand message: Notification 2" }).elements(),
  ).toHaveLength(0);
  await screen.getByRole("button", { name: "Expand message: Notification 3" }).click();
  expect(screen.getByRole("button", { name: "Expand group · 3 items" }).element()).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  expect(
    screen.getByRole("button", { name: "Expand message: Notification 2" }).elements(),
  ).toHaveLength(0);
  await screen.getByText("Notification 3", { exact: true }).click();
  expect(
    screen.getByRole("button", { name: "Collapse message: Notification 3" }).element(),
  ).toHaveAttribute("aria-expanded", "true");
  expect(screen.container.querySelectorAll("[data-inbox-notice]")[1]).toBe(node);
  const oldAction = screen
    .getByRole("button", { name: "Expand message: Notification 2" })
    .element();
  if (oldAction instanceof HTMLElement) oldAction.focus();
  await screen.rerender(view([4, 3, 2, 1]));
  expect(
    screen.getByRole("button", { name: "Expand message: Notification 2" }).element(),
  ).toHaveFocus();
  expect(
    screen.getByRole("button", { name: "Expand message: Notification 4" }).elements(),
  ).toHaveLength(0);
  await screen.getByRole("button", { name: "Show 1 new notifications" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Expand message: Notification 4" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Expand message: Notification 2" }).click();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("button", { name: "Expand group · 4 items" }))
    .toHaveFocus();
  expect(
    screen.getByRole("button", { name: "Expand message: Notification 2" }).elements(),
  ).toHaveLength(0);
  expect(save).not.toHaveBeenCalled();
});

it.each(["ember", "dark"])(
  "renders distinct matte card layers over the actual %s floating panel",
  async (theme) => {
    await using screen = await render(
      <div data-exodus-shell="" data-exodus-theme={theme}>
        <FloatingDetailsCard open mode="docked" ariaLabel="Inbox material">
          <InboxNotificationArchiveArea
            environmentId={environmentId}
            generation={1}
            notifications={[3, 2, 1].map(notice)}
            save={vi.fn(async () => "ok" as const)}
            onOpen={vi.fn(async () => true)}
          />
        </FloatingDetailsCard>
      </div>,
    );
    const panel = screen.container.querySelector("[data-slot=floating-details-card]")!;
    const panelStyle = getComputedStyle(panel);
    expect(panelStyle.backgroundImage).toContain("linear-gradient");
    const panelFill = panelStyle.backgroundColor;
    const peakSheen = /rgba?\([^)]+\)/.exec(panelStyle.backgroundImage)?.[0] ?? "transparent";
    const context = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true })!;
    function luminance(...layers: string[]) {
      context.clearRect(0, 0, 1, 1);
      for (const layer of layers) {
        context.fillStyle = layer;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data, (byte) => {
        const n = byte / 255;
        return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    }
    const papers = [...panel.querySelectorAll("[data-inbox-message-paper]")];
    expect(papers).toHaveLength(3);
    const [front, middle, rear] = papers.map((paper) => {
      const style = getComputedStyle(paper);
      expect(style.backgroundImage).toBe("none");
      expect(style.boxShadow).not.toContain("inset");
      return luminance(panelFill, peakSheen, style.backgroundColor);
    });
    if (theme === "ember") {
      // Reject the older, heavier gray face and backing even if their separation passed.
      expect(front!).toBeGreaterThan(0.83);
      expect(rear!).toBeGreaterThan(0.69);
    }
    const direction = theme === "dark" ? 1 : -1;
    const minimumTierGap = theme === "dark" ? 0.009 : 0.06;
    expect(front! - middle!).toBeGreaterThan(minimumTierGap);
    expect(middle! - rear!).toBeGreaterThan(minimumTierGap);
    const lightestPanel = luminance(panelFill, peakSheen);
    expect((front! - lightestPanel) * direction).toBeGreaterThan(theme === "dark" ? 0.025 : 0.09);
    expect((rear! - lightestPanel) * direction).toBeGreaterThan(theme === "dark" ? 0.006 : 0.18);
    const mark = papers[0]!.querySelector("[data-inbox-source-mark]")!;
    expect(getComputedStyle(mark).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    const expand = papers[0]!.querySelector("[data-inbox-single-toggle]")!;
    const quiet = luminance(getComputedStyle(expand).color);
    expect(
      (Math.max(quiet, front!) + 0.05) / (Math.min(quiet, front!) + 0.05),
    ).toBeGreaterThanOrEqual(4.5);
  },
);

it("lets a keyboard user retry a failed receipt without losing the card or triggering a neighboring approval", async () => {
  const request = Promise.withResolvers<"ok" | "failed">();
  const save = vi
    .fn()
    .mockImplementationOnce(() => request.promise)
    .mockResolvedValueOnce("ok");
  const unrelatedApproval = vi.fn();
  await using screen = await render(
    <InboxCard
      activeTab="activity"
      runningTasks={[]}
      pendingItems={[]}
      activityEntries={[]}
      notificationArchive={
        <>
          <InboxNotificationArchiveArea
            environmentId={environmentId}
            generation={1}
            notifications={[notice(3)]}
            save={save}
            onOpen={vi.fn(async () => true)}
          />
          <button type="button" onClick={unrelatedApproval}>
            Approve example
          </button>
        </>
      }
    />,
  );
  await screen.getByRole("button", { name: "Expand message: Notification 3" }).click();
  const archive = screen.getByRole("button", { name: "Archive Notification 3" });
  const control = archive.element();
  if (control instanceof HTMLElement) control.focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(archive).toHaveAttribute("aria-disabled", "true");
  await act(async () => request.resolve("failed"));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not update this notification. Try again.");
  expect(archive.element()).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(save).toHaveBeenNthCalledWith(1, entry(3), true);
  expect(save).toHaveBeenNthCalledWith(2, entry(3), true);
  expect(unrelatedApproval).not.toHaveBeenCalled();
});

it("requires a real horizontal release, and does not send again on the swipe click", async () => {
  const save = vi.fn(async () => "ok" as const);
  const changed = vi.fn();
  await using screen = await render(
    <ul style={{ width: 350 }}>
      <InboxNotificationCard
        message={notice(3).activity}
        kind="environment"
        sourceLabel="Calendar"
        archiveAction={{ entry: entry(3), save, onSaved: changed }}
      />
    </ul>,
  );
  await screen.getByRole("button", { name: "Expand message: Notification 3" }).click();
  const row = screen.container.querySelector<HTMLElement>("[data-inbox-notice]");
  const hit = row?.querySelector<HTMLButtonElement>("[data-archive-notification]");
  const text = row?.querySelector<HTMLElement>("[data-notification-text]");
  expect(hit).toBeDefined();
  expect(text).toBeDefined();
  if (!row || !hit || !text) return;
  const send = (target: HTMLElement, type: string, dx: number, dy: number) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerId: 1,
        clientX: 140 + dx,
        clientY: 140 + dy,
        bubbles: true,
        button: 0,
        isPrimary: true,
        cancelable: true,
      }),
    );
  const drag = (target: HTMLElement, dx: number, dy: number) => {
    send(target, "pointerdown", 0, 0);
    send(row, "pointermove", dx, dy);
    send(row, "pointerup", dx, dy);
  };
  await act(async () => {
    drag(hit, -40, 0);
    hit.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    drag(hit, 6, 90);
    drag(text, 125, 1);
  });
  expect(save).not.toHaveBeenCalled();
  for (const direction of [-110, 110]) {
    await act(async () => {
      drag(hit, direction, 0);
      hit.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
    });
  }
  expect(save.mock.calls).toEqual([
    [entry(3), true],
    [entry(3), true],
  ]);
  expect(changed.mock.calls).toEqual([[true], [true]]);
});

it("cancels an active deck transition when the app requests reduced motion", async () => {
  const previous = document.documentElement.getAttribute("data-ex-reduced-motion");
  document.documentElement.removeAttribute("data-ex-reduced-motion");
  try {
    await using screen = await render(
      <div data-exodus-shell="" data-exodus-theme="ember">
        <InboxNotificationArchiveArea
          environmentId={environmentId}
          generation={1}
          notifications={[notice(3), notice(2), notice(1)]}
          save={vi.fn(async () => "ok" as const)}
          onOpen={vi.fn(async () => true)}
        />
      </div>,
    );
    const button = screen.container.querySelector<HTMLButtonElement>("[data-inbox-group-toggle]")!;
    await act(() => button.click());
    const list = screen.container.querySelector<HTMLElement>("[data-inbox-deck]")!;
    const animations = list
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target?.hasAttribute("data-inbox-notice"),
      );
    expect(animations.length).toBeGreaterThan(0);
    await act(() => document.documentElement.setAttribute("data-ex-reduced-motion", "true"));
    await expect
      .poll(() => animations.every((animation) => animation.playState === "idle"))
      .toBe(true);
    expect(list.getAttribute("data-open")).toBe("true");
  } finally {
    if (previous === null) document.documentElement.removeAttribute("data-ex-reduced-motion");
    else document.documentElement.setAttribute("data-ex-reduced-motion", previous);
  }
});

it("uses a separate history page for old archived rows and labels restoration without claiming the live list", async () => {
  archived.entries = [entry(1, true)];
  const save = vi.fn(async () => "ok" as const);
  await using screen = await render(
    <InboxNotificationArchiveArea
      environmentId={environmentId}
      generation={1}
      notifications={[notice(3)]}
      save={save}
      onOpen={vi.fn(async () => true)}
    />,
  );
  await screen.getByRole("button", { name: "Archived", exact: true }).click();
  await screen.getByRole("button", { name: "Unarchive Notification 1" }).click();
  expect(save).toHaveBeenCalledExactlyOnceWith(entry(1, true), false);
  await expect.element(screen.getByText("Notification unarchived.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Archive Notification 1" }).elements()).toHaveLength(0);
});

it("opens only the selected verified IMAP event and archives only against a matching receipt", async () => {
  const save = vi.fn(async () => "ok" as const);
  const open = vi.fn(async () => true);
  const { target, subscriptionId } = entry(12);
  const imap: ObservedNotification = {
    source: { kind: "imap", scope: "private-mailbox" },
    archive: entry(12),
    activity: {
      ...notice(12).activity,
      inboxNotification: target,
      inboxObservationTarget: {
        kind: "observation",
        subscriptionId,
        eventId: target.eventId,
        sourceId: target.sourceRef.sourceId,
        sourceRevision: target.sourceRef.revision,
      },
    },
  };
  const other: ObservedNotification = {
    source: { kind: "imap", scope: "other-private-mailbox" },
    activity: notice(13).activity,
  };
  await using screen = await render(
    <InboxNotificationArchiveArea
      environmentId={environmentId}
      generation={1}
      notifications={[imap, other]}
      save={save}
      onOpen={open}
    />,
  );
  expect(screen.container.querySelectorAll("[data-inbox-deck-group]")).toHaveLength(2);
  for (const control of screen.container.querySelectorAll<HTMLButtonElement>(
    "[data-inbox-single-toggle]",
  )) {
    await act(() => control.click());
  }
  await expect
    .element(screen.getByText("Read-only here. Archiving is unavailable for this notification."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Go to source" }).click();
  expect(open).toHaveBeenCalledExactlyOnceWith(imap.activity.id);
  expect(save).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Archive Mail update" }).click();
  expect(save).toHaveBeenCalledExactlyOnceWith(entry(12), true);
});

it("reverses a single paper disclosure and removes its actions from focus as soon as it closes", async () => {
  const save = vi.fn(async () => "ok" as const);
  await using screen = await render(
    <div data-exodus-shell="" data-exodus-theme="ember">
      <InboxNotificationArchiveArea
        environmentId={environmentId}
        generation={1}
        notifications={[
          notice(1),
          { ...notice(2), source: { kind: "environment", scope: "second" } },
        ]}
        save={save}
        onOpen={vi.fn(async () => true)}
      />
    </div>,
  );
  const button = screen
    .getByRole("button", { name: "Expand message: Notification 1" })
    .element() as HTMLButtonElement;
  const panel = screen.container.querySelector<HTMLElement>(
    "[data-inbox-notice] [data-slot=collapsible-panel]",
  )!;
  const following = screen.container.querySelectorAll("[data-inbox-deck-group]")[1]!;
  const start = following.getBoundingClientRect().top;
  const press = async () =>
    act(() => {
      button.click();
    });
  await press();
  expect(panel.inert).toBe(false);
  await new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
  expect(getComputedStyle(panel).transitionProperty).toContain("height");
  await press();
  expect(panel.inert).toBe(true);
  await press();
  await expect.poll(() => following.getBoundingClientRect().top).toBeGreaterThan(start + 10);
  const action = screen.getByRole("button", { name: "Archive Notification 1" }).element();
  if (action instanceof HTMLElement) action.focus();
  await userEvent.keyboard("{Escape}");
  expect(panel.inert).toBe(true);
  expect(button).toHaveFocus();
  await expect.poll(() => following.getBoundingClientRect().top).toBeCloseTo(start, 0);
  expect(save).not.toHaveBeenCalled();
});

it("offers verification retry without treating missing pages as empty or counting Bot results", async () => {
  const retry = vi.fn();
  const group = [1, 2].map((id) => ({
    ...notice(id),
    source: { kind: "bot" as const, scope: "chat", label: "Maple" },
  }));
  const view = (notifications: readonly ObservedNotification[]) => (
    <InboxNotificationArchiveArea
      environmentId={environmentId}
      generation={1}
      notifications={notifications}
      save={vi.fn()}
      onOpen={vi.fn()}
      onRetryVerification={retry}
    />
  );
  await using screen = await render(view([]));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Some notifications could not be checked.");
  await expect.element(screen.getByText(/Add a subscription/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Retry" }).click();
  expect(retry).toHaveBeenCalledOnce();
  await screen.rerender(view(group));
  const toggle = screen.getByRole("button", { name: "Expand results" });
  await expect.element(toggle).toBeVisible();
  expect(toggle.element().textContent).not.toMatch(/\d/);
  await toggle.click();
  await expect.element(screen.getByText("Notification 2")).toBeVisible();
});
