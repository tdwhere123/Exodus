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
