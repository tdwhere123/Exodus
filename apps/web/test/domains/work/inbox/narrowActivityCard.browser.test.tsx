import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { projectAttention } from "~/domains/work/attention/attentionController";
import { ConnectedInboxControllerView } from "~/domains/work/inbox/ConnectedInboxHost";
import { useActivityRightDock } from "~/domains/work/inbox/activityRightDock";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { createPanelsLayoutEngineInstance, PanelsLayoutSurface } from "~/space/PanelsLayoutEngine";
import {
  createDefaultSpaceLayout,
  type LayoutFrame,
  type LayoutOutletSlot,
} from "~/space/spaceLayout";
import { ActivityColumnContext, createActivityColumn } from "~/space/layout/activityColumn";
import { resolveExodusThemeAttributes } from "~/ui/theme";
// The dock is positioned by production utilities; without them a side card steals timeline height.
import "~/index.css";
import "~/space/space.css";
import "~/domains/conversation/timeline/timeline.css";
import "~/domains/relations/avatar/avatar.css";

import { emptyObservation } from "../attention/attentionFixtures";
import { render } from "../../../render";

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => "decision-from-inbox",
}));
vi.mock("~/domains/work/attention/useAttentionController", () => ({
  useAttentionController: vi.fn(),
}));

function mountConversation(slot: LayoutOutletSlot, element: HTMLElement | null) {
  if (slot !== "activity" || element === null || element.childElementCount > 0) return;
  element.innerHTML = `
    <div data-slot="conversation-header">Conversation</div>
    <p data-conversation-message="">The message stream stays visible.</p>
    <form data-slot="conversation-timeline-composer" style="position:absolute;inset-inline:0;bottom:0">
      <textarea aria-label="Draft"></textarea>
      <button type="button">Send</button>
    </form>
  `;
}

function mountShortConversation(slot: LayoutOutletSlot, element: HTMLElement | null) {
  if (slot !== "activity" || element === null || element.childElementCount > 0) return;
  element.innerHTML = `
    <div style="display:flex;flex-direction:column;height:100%;min-height:0">
      <div data-slot="conversation-header" style="height:48px;flex:none">Conversation</div>
      <div data-slot="conversation-timeline-stage" style="flex:1;position:relative;min-height:0">
        <p data-conversation-message="">The message stream stays visible.</p>
        <form data-slot="conversation-timeline-composer" style="position:absolute;inset-inline:0;bottom:0;height:162px">
          <textarea aria-label="Draft"></textarea>
        </form>
      </div>
    </div>
  `;
}

function mountEmptyConversation(slot: LayoutOutletSlot, element: HTMLElement | null) {
  if (slot !== "activity" || element === null || element.childElementCount > 0) return;
  element.innerHTML = `
    <div data-slot="conversation-timeline">
      <div data-slot="conversation-header" style="height:44px;flex:none">Conversation</div>
      <div data-slot="conversation-timeline-stage" data-has-composer="true" style="--ex-timeline-composer-block:162px">
        <div data-slot="conversation-timeline-body">
          <section data-slot="conversation-empty" data-empty-kind="main">
            <div data-slot="neighbor-avatar" style="height:156px;width:132px">Portrait</div>
            <h2 data-slot="conversation-empty-title">Hi, I'm Robin.</h2>
            <p data-slot="conversation-empty-subtitle">What's on your mind? Everyday things, a book, or a project.</p>
          </section>
        </div>
        <form data-slot="conversation-timeline-composer" style="height:162px">
          <textarea aria-label="Draft"></textarea>
        </form>
      </div>
    </div>
  `;
}

function ShellCards({
  short = false,
  empty = false,
}: {
  readonly short?: boolean;
  readonly empty?: boolean;
}) {
  const [width, setWidth] = useState(empty ? 562 : 360);
  const [slot, setSlot] = useState<RightDockSlot>(null);
  const [engine] = useState(() => createPanelsLayoutEngineInstance());
  const dock = useActivityRightDock(slot !== null);
  const projection = projectAttention({
    domainState: emptyDomainProjectionState,
    observationState: emptyObservation,
    workflowQuestions: [],
  });
  const frame: LayoutFrame = {
    revision: 1,
    resourcePresentation: "dock",
    layout: {
      ...createDefaultSpaceLayout(),
      resources: { ...createDefaultSpaceLayout().resources, collapsed: true },
    },
  };
  return (
    <div
      {...resolveExodusThemeAttributes()}
      style={{
        width,
        height: short ? 360 : empty ? 640 : 720,
        display: "flex",
        flexDirection: "column",
      }}
    >
      <button type="button" onClick={() => setWidth(360)}>
        Narrow
      </button>
      <button type="button" onClick={() => setWidth(1200)}>
        Wide
      </button>
      <ConnectedInboxControllerView
        activeSlot={slot}
        onActiveSlotChange={setSlot}
        projection={projection}
        dispatch={async () => true}
        onOpenResource={() => undefined}
        onViewAllActivity={() => undefined}
        companionContent={
          <p style={short || empty ? { height: 244 } : undefined}>Companion body</p>
        }
        dock={{
          placement: dock.placement,
          portalContainer: dock.placement ? dock.portalContainer : dock.flowContainer,
          mode: "docked",
        }}
        renderAnchor={(inbox) => (
          <>
            {inbox}
            <button
              type="button"
              aria-label="Companion Card"
              onClick={() => setSlot((current) => (current === "companion" ? null : "companion"))}
            >
              Companion
            </button>
          </>
        )}
      />
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <PanelsLayoutSurface
          engine={engine}
          frame={frame}
          availableWidthPx={width}
          bindOutlet={
            empty ? mountEmptyConversation : short ? mountShortConversation : mountConversation
          }
        />
      </div>
    </div>
  );
}

function draftAndStreamStay() {
  const message = document.querySelector("[data-conversation-message]");
  const draft = document.querySelector("textarea[aria-label='Draft']");
  const send = [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Send",
  );
  const card = document.querySelector("[data-slot='floating-details-card']");
  expect(message).not.toBeNull();
  expect(draft).not.toBeNull();
  expect(send).not.toBeNull();
  expect(card?.contains(message)).not.toBe(true);
  expect(card?.contains(draft)).not.toBe(true);
  expect(card?.contains(send ?? null)).not.toBe(true);
}

it("opens Inbox and Companion below the dock threshold without covering the conversation", async () => {
  const columnState = createActivityColumn();
  await using screen = await render(
    <ActivityColumnContext value={columnState}>
      <ShellCards />
    </ActivityColumnContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
  draftAndStreamStay();
  expect(
    document
      .querySelector("[data-ex-activity-card-host]")
      ?.contains(document.querySelector("[data-slot='floating-details-card']")),
  ).toBe(true);
  expect(columnState.readActivityDockReserve()).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Wide" }));
  await expect
    .poll(() => document.querySelector("[data-ex-activity-column]")?.clientWidth ?? 0)
    .toBeGreaterThan(800);
  await expect.poll(columnState.readActivityDockReserve).not.toBeNull();
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
  draftAndStreamStay();
  expect(
    document
      .querySelector("[data-ex-activity-card-host]")
      ?.contains(document.querySelector("[data-slot='floating-details-card']")),
  ).not.toBe(true);

  await userEvent.click(screen.getByRole("button", { name: "Narrow" }));
  await expect.poll(columnState.readActivityDockReserve).toBeNull();
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
  draftAndStreamStay();

  await userEvent.click(screen.getByRole("button", { name: "Companion Card" }));
  await expect.element(screen.getByText("Companion body")).toBeVisible();
  draftAndStreamStay();
  await userEvent.click(screen.getByRole("button", { name: "Wide" }));
  await expect.poll(columnState.readActivityDockReserve).not.toBeNull();
  await expect.element(screen.getByText("Companion body")).toBeVisible();
  draftAndStreamStay();
});

it("keeps the selected Inbox tab and draft when the open panel moves between layouts", async () => {
  const columnState = createActivityColumn();
  await using screen = await render(
    <ActivityColumnContext value={columnState}>
      <ShellCards />
    </ActivityColumnContext>,
  );
  const draft = screen.getByRole("textbox", { name: "Draft" });
  await draft.fill("Unsent draft");
  await userEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
  const activity = screen.getByRole("region", { name: "Activity" });
  await expect.element(activity).toBeVisible();

  for (const [layout, docked] of [
    ["Wide", true],
    ["Narrow", false],
  ] as const) {
    await userEvent.click(screen.getByRole("button", { name: layout }));
    await expect
      .poll(() => {
        const flow = screen.container.querySelector("[data-ex-activity-card-host]");
        const card = screen.container.querySelector("[data-slot='floating-details-card']");
        return card === null ? null : flow?.contains(card);
      })
      .toBe(!docked);
    await expect.element(activity).toBeVisible();
    await expect.element(draft).toHaveValue("Unsent draft");
    draftAndStreamStay();
  }

  await userEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await expect.element(activity).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Inbox" }));
  await expect.element(screen.getByRole("region", { name: "Needs you" })).toBeVisible();
});

it.each(["narrow", "wide"] as const)(
  "restores focus to the Inbox button after keyboard activation of Close inbox in %s layout",
  async (layout) => {
    const columnState = createActivityColumn();
    await using screen = await render(
      <ActivityColumnContext value={columnState}>
        <ShellCards />
      </ActivityColumnContext>,
    );
    if (layout === "wide") await screen.getByRole("button", { name: "Wide" }).click();
    const draft = screen.getByRole("textbox", { name: "Draft" });
    await draft.fill("Unsent draft");
    const opener = screen.getByRole("button", { name: "Inbox", exact: true });
    (opener.element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    const close = screen.getByRole("button", { name: "Close inbox" });
    await expect.element(close).toBeVisible();
    await expect
      .poll(() => {
        const flow = screen.container.querySelector("[data-ex-activity-card-host]");
        const card = screen.container.querySelector("[data-slot='floating-details-card']");
        return card === null ? null : flow?.contains(card);
      })
      .toBe(layout === "narrow");

    await userEvent.keyboard("{Tab}");
    await expect.element(screen.getByRole("button", { name: "Return to companion" })).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(close).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(opener).toHaveAttribute("aria-expanded", "false");
    await expect.element(close).not.toBeInTheDocument();
    await expect.element(opener).toHaveFocus();
    await expect.element(draft).toHaveValue("Unsent draft");
  },
);

it("keeps a readable strip above the composer when the inline Companion card is tall", async () => {
  const columnState = createActivityColumn();
  await using screen = await render(
    <ActivityColumnContext value={columnState}>
      <ShellCards short />
    </ActivityColumnContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Companion Card" }));
  await expect.element(screen.getByText("Companion body")).toBeVisible();
  await expect
    .poll(() => {
      const stage = screen.container.querySelector("[data-slot='conversation-timeline-stage']");
      const composer = screen.container.querySelector(
        "[data-slot='conversation-timeline-composer']",
      );
      if (!stage || !composer) return -1;
      return composer.getBoundingClientRect().top - stage.getBoundingClientRect().top;
    })
    .toBeGreaterThanOrEqual(47);
  await screen.getByRole("textbox", { name: "Draft" }).fill("Draft remains editable");
  await expect
    .element(screen.getByRole("textbox", { name: "Draft" }))
    .toHaveValue("Draft remains editable");
});

it("keeps the greeting above the composer with an inline Companion card and retains the wide portrait", async () => {
  const columnState = createActivityColumn();
  await using screen = await render(
    <ActivityColumnContext value={columnState}>
      <ShellCards empty />
    </ActivityColumnContext>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Companion Card" }));
  await expect.element(screen.getByText("Companion body")).toBeVisible();
  const find = (slot: string) =>
    screen.container.querySelector<HTMLElement>(`[data-slot="${slot}"]`)!;
  const position = (slot: string) => find(slot).getBoundingClientRect();
  await expect
    .poll(() =>
      Math.round(
        position("conversation-timeline-composer").top -
          position("conversation-empty-subtitle").bottom,
      ),
    )
    .toBeGreaterThanOrEqual(8);
  expect(position("conversation-empty-title").top).toBeGreaterThanOrEqual(
    position("conversation-timeline-stage").top,
  );

  const draft = screen.getByRole("textbox", { name: "Draft" });
  await draft.fill("Still here");
  await userEvent.click(screen.getByRole("button", { name: "Wide" }));
  await expect.poll(columnState.readActivityDockReserve).not.toBeNull();
  await expect
    .poll(() => getComputedStyle(find("floating-details-dock")).position)
    .toBe("absolute");
  await expect.poll(() => position("neighbor-avatar").height).toBe(156);
  await expect.element(draft).toHaveValue("Still here");
});
