import { useState } from "react";
import { PopoverCreateHandle } from "~/ui/overlays/popover";
import { RightDockCardHost } from "~/domains/work/inbox/RightDockCardHost";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import {
  CompactionId,
  RestartSummaryConfirmationCardL1,
  SegmentConfirmRestartSummaryCommand,
  SegmentRestartCommand,
  SegmentOpenNewCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  BindingId,
  BotId,
  ConversationId,
  ProjectId,
  ReceiptId,
  RequestId,
  Revision,
  SourceId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../conversation.test.css";
import "~/ui/tokens.css";
import "~/ui/crate.css";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import zh from "~/i18n/translations/zh.json";
import { render } from "../../../render";
import { ConversationTimelineContent } from "~/domains/conversation/timeline/ConversationTimelineContent";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";
import { timelineItem, timelineWindow } from "../timeline/timeline.test-fixtures";
import {
  ConversationHeader,
  ConversationWorkLocation,
} from "~/domains/conversation/header/ConversationHeader";
import { RestartSummaryConfirmationCard } from "~/domains/conversation/header/RestartSegmentDialog";
import type { HeaderProjectLike } from "~/domains/conversation/header/headerTypes";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
});

const timestamp = "2026-11-30T10:00:00.000Z";
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeRestartCard = Schema.decodeSync(RestartSummaryConfirmationCardL1);

const BOT_ID = BotId.make("bot-lin");
const CONV_ID = ConversationId.make("conv-main");
const BIND_PROJECTLESS = BindingId.make("bind-projectless");
const BIND_PROJECT = BindingId.make("bind-project");
const PROJ_EXODUS = ProjectId.make("proj-exodus");
const PROJ_UNGRANTED = ProjectId.make("proj-restricted");

const PROJECTS: readonly HeaderProjectLike[] = [
  { id: PROJ_EXODUS, title: "Exodus", workspaceRoot: "/work/exodus" },
  { id: PROJ_UNGRANTED, title: "Restricted", workspaceRoot: "/work/restricted" },
];

function makeDomainState(projectId: ProjectId | null, botName = "Lin") {
  const currentBindingId = projectId === null ? BIND_PROJECTLESS : BIND_PROJECT;
  return foldDomainProjectionStream([
    decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-1", sequence: 8 }),
        bots: [
          {
            botId: BOT_ID,
            name: botName,
            avatar: "lin",
            identityColor: "ember",
            defaultModel: null,
            lifecycle: "active",
            isMain: true,
            deletionBarrierAt: null,
            version: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
        grants: [
          {
            botId: BOT_ID,
            projectId: PROJ_UNGRANTED,
            status: "revoked",
            access: "read",
            revision: 2,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          {
            botId: BOT_ID,
            projectId: PROJ_EXODUS,
            status: "active",
            revision: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
        conversations: [
          {
            conversationId: CONV_ID,
            kind: "main",
            botId: BOT_ID,
            version: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        ],
        bindings: [
          {
            bindingId: BIND_PROJECTLESS,
            conversationId: CONV_ID,
            botId: BOT_ID,
            kind: "bot_main",
            generation: 1,
            projectId: null,
            threadId: ThreadId.make("thread-1"),
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: "2026-11-30T08:00:00.000Z",
            updatedAt: "2026-11-30T08:00:00.000Z",
          },
          {
            bindingId: BIND_PROJECT,
            conversationId: CONV_ID,
            botId: BOT_ID,
            kind: "bot_main",
            generation: 2,
            projectId: PROJ_EXODUS,
            threadId: ThreadId.make("thread-2"),
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: "2026-11-30T09:00:00.000Z",
            updatedAt: "2026-11-30T09:00:00.000Z",
          },
        ],
        currentBindings: [
          {
            scope: { kind: "conversation", conversationId: CONV_ID },
            bindingId: currentBindingId,
            version: 5,
            updatedAt: timestamp,
          },
        ],
      },
    }),
  ]);
}

function makeSwitchedReceipt(
  command: CommandEnvelope["command"],
  projectId: ProjectId | null,
): CommandReceipt {
  return {
    receiptId: ReceiptId.make("rcpt-ok"),
    requestId: RequestId.make("req-ok"),
    command,
    createdAt: timestamp,
    outcome: {
      kind: "success" as const,
      value: {
        kind: "switched" as const,
        botId: BOT_ID,
        conversationId: CONV_ID,
        binding: {
          botId: BOT_ID,
          conversationId: CONV_ID,
          bindingId: BIND_PROJECT,
          generation: 4,
          threadId: ThreadId.make("thread-4"),
          projectId,
          status: "valid" as const,
          invalidationReason: null,
          version: 6,
        },
        previousBindingId: BIND_PROJECT,
        action: "restarted" as const,
        handoffPrepared: false,
        handoffId: null,
      },
    },
  } as CommandReceipt;
}

describe("ConversationHeader interactive flows", () => {
  it("keeps one grant-aware location below the draft through the first message", async () => {
    const dispatch = vi.fn();
    const state = makeDomainState(null);
    const layout = (empty: boolean) => (
      <div data-exodus-shell="" style={{ width: 320, height: 440 }}>
        <ConversationTimelineContent
          conversationId={CONV_ID}
          environmentId={null}
          visible
          source={
            empty
              ? { kind: "unbound" }
              : {
                  kind: "native",
                  queries: {
                    latest: async () =>
                      timelineWindow(
                        [
                          {
                            ...timelineItem("hello", 1, BIND_PROJECTLESS, { type: "user_message" }),
                            conversationId: CONV_ID,
                          },
                        ],
                        { conversationId: CONV_ID },
                      ),
                    windowAround: vi.fn(),
                  },
                }
          }
          readState={null}
          requestId={() => "request"}
          dispatch={dispatch}
          renderHeader={() => (
            <ConversationHeader
              showProjectMenu={false}
              botId={BOT_ID}
              domainState={state}
              projects={PROJECTS}
              onDispatchEnvelope={dispatch}
            />
          )}
          renderComposer={() => (
            <>
              <textarea aria-label="Draft" />
              <ComposerSurface.ContextStrip>
                <div data-slot="composer-location">
                  <ConversationWorkLocation
                    botId={BOT_ID}
                    domainState={state}
                    projects={PROJECTS}
                    location={{ kind: "none" }}
                    host={null}
                    online
                    display="smart"
                    onDispatchEnvelope={dispatch}
                  />
                </div>
                <span data-composer-context="">Context window</span>
              </ComposerSurface.ContextStrip>
            </>
          )}
        />
      </div>
    );
    await using screen = await render(layout(true), { router: false });
    const input = screen.getByRole("textbox", { name: "Draft" });
    await input.fill("Keep this draft");
    const editor = input.element();
    const trigger = screen.getByRole("button", { name: "Select project", exact: true });
    await expect.element(trigger).toBeVisible();
    expect(
      trigger.element().closest('[data-slot="conversation-timeline-composer"]'),
    ).not.toBeNull();
    const location = trigger.element();
    expect(location.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      editor.getBoundingClientRect().bottom,
    );
    location.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(trigger).toHaveFocus();
    await trigger.click();
    const restricted = page.getByRole("menuitem", { name: "Restricted Requires project access" });
    await expect.element(restricted).toHaveAttribute("aria-description", "/work/restricted");
    await userEvent.click(restricted);
    await expect.element(page.getByRole("dialog")).toBeVisible();
    expect(page.getByRole("dialog").element().textContent).toContain(
      "Allow Lin to access /work/restricted and switch",
    );
    await userEvent.keyboard("{Escape}");
    expect(dispatch).not.toHaveBeenCalled();
    await screen.rerender(layout(false));
    await expect.element(screen.getByText("hello")).toBeVisible();
    await expect.element(trigger).toBeVisible();
    expect(trigger.element()).toBe(location);
    expect(location.closest("header")).toBeNull();
    const strip = location.closest('[data-slot="composer-context-strip"]')!;
    const meter = strip.querySelector("[data-composer-context]")!;
    expect(location.getBoundingClientRect().right).toBeLessThanOrEqual(
      meter.getBoundingClientRect().left,
    );
    expect(input.element()).toBe(editor);
    await expect.element(input).toHaveValue("Keep this draft");
    expect(
      screen.container.querySelectorAll('[data-slot="conversation-header-project"]'),
    ).toHaveLength(1);
  });

  it("distinguishes same-name workspaces by path and requests access for the one selected", async () => {
    const onGrantRequired = vi.fn();
    const onDispatchEnvelope = vi.fn(async (envelope: CommandEnvelope) =>
      makeSwitchedReceipt(envelope.command, null),
    );
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(null)}
          projects={PROJECTS.map((project) => ({ ...project, title: "Alpha" }))}
          onGrantRequired={onGrantRequired}
          onDispatchEnvelope={onDispatchEnvelope}
        />
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Select project", exact: true }));
    await expect.element(page.getByText("/work/exodus", { exact: true })).toBeVisible();
    await expect.element(page.getByText("/work/restricted", { exact: true })).toBeVisible();
    await userEvent.click(page.getByText("/work/restricted", { exact: true }));
    expect(onGrantRequired).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "grantRequired", projectId: PROJ_UNGRANTED }),
    );
    expect(onDispatchEnvelope).not.toHaveBeenCalled();
  });

  it("toggles companion from subject & rightmost icon, blocks ungranted project switch, and switches to personal", async () => {
    const onToggleCompanion = vi.fn();
    const onOpenSearch = vi.fn();
    const onGrantRequired = vi.fn();
    const onDispatchEnvelope = vi.fn(async (envelope: CommandEnvelope) =>
      makeSwitchedReceipt(envelope.command, null),
    );

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(null)}
          projects={PROJECTS}
          companionOpen={false}
          onToggleCompanion={onToggleCompanion}
          onOpenSearch={onOpenSearch}
          onGrantRequired={onGrantRequired}
          onDispatchEnvelope={onDispatchEnvelope}
          createRequestId={() => "req-1"}
        />
      </GTProvider>,
      { router: false },
    );

    const projectlessTrigger = screen.container.querySelector(
      '[data-slot="conversation-header-project"]',
    );
    expect(projectlessTrigger).not.toBeNull();
    expect(projectlessTrigger?.getAttribute("data-projectless")).toBe("true");
    expect(screen.container.querySelector('[data-slot="conversation-header-search"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Actions", exact: true }).query()).not.toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Select project", exact: true }));
    await expect.element(page.getByRole("menuitem", { name: "Exodus", exact: true })).toBeVisible();
    expect(page.getByRole("menu").elements()).toHaveLength(1);
    await expect
      .element(page.getByRole("menuitem", { name: "Open new segment without prior turns" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitem", { name: "Restart segment…" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="conversation-header-subject"]',
      )!,
    );
    await userEvent.click(screen.getByRole("button", { name: "Companion card" }));
    expect(onToggleCompanion).toHaveBeenCalledTimes(2);
    expect(onOpenSearch).not.toHaveBeenCalled();

    await screen.rerender(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(PROJ_EXODUS)}
          projects={PROJECTS}
          companionOpen
          onToggleCompanion={onToggleCompanion}
          onOpenSearch={onOpenSearch}
          onGrantRequired={onGrantRequired}
          onDispatchEnvelope={onDispatchEnvelope}
          createRequestId={() => "req-1"}
        />
      </GTProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Project context: Exodus" }));
    await expect
      .element(page.getByRole("menuitem", { name: "Exodus Current project" }))
      .toHaveAttribute("aria-current", "true");
    await expect
      .element(page.getByRole("menuitem", { name: "Restore segment" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitem", { name: "Restricted Requires project access" }))
      .toBeVisible();
    await userEvent.click(
      page.getByRole("menuitem", { name: "Restricted Requires project access" }),
    );

    expect(onGrantRequired).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "grantRequired",
        botId: BOT_ID,
        projectId: PROJ_UNGRANTED,
      }),
    );
    expect(onDispatchEnvelope).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Project context: Exodus" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Leave folder" }));

    expect(onDispatchEnvelope).toHaveBeenCalledTimes(1);
    expect(onDispatchEnvelope.mock.calls[0]![0]).toMatchObject({
      command: SegmentSwitchProjectCommand,
      expectedVersion: 5,
      payload: {
        botId: BOT_ID,
        projectId: null,
      },
    });
  });

  it("opens a clean new segment using the Chinese menu action and the current project", async () => {
    const onDispatchEnvelope = vi.fn(async () =>
      makeSwitchedReceipt(SegmentOpenNewCommand, PROJ_EXODUS),
    );
    await using screen = await render(
      <GTProvider locale="zh" translations={{ zh }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(PROJ_EXODUS)}
          projects={PROJECTS}
          onToggleCompanion={() => {}}
          onDispatchEnvelope={onDispatchEnvelope}
          createRequestId={() => "open-new-segment"}
        />
      </GTProvider>,
      { router: false },
    );
    await userEvent.click(screen.getByRole("button", { name: "操作", exact: true }));
    const item = page.getByRole("menuitem", { name: "开启新分段（不带旧对话）" });
    await expect.element(item).toBeVisible();
    const label = item.element().querySelector('[data-slot="menu-item-label"]');
    expect(label).not.toBeNull();
    expect(label!.scrollWidth).toBeLessThanOrEqual(label!.clientWidth);
    await userEvent.click(item);
    expect(onDispatchEnvelope).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        command: SegmentOpenNewCommand,
        expectedVersion: 5,
        payload: { botId: BOT_ID, projectId: PROJ_EXODUS },
      }),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("restores past context from Actions without putting project controls in that menu", async () => {
    const onDispatchEnvelope = vi.fn(async () => makeSwitchedReceipt(SegmentRestoreCommand, null));

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(PROJ_EXODUS)}
          projects={PROJECTS}
          onDispatchEnvelope={onDispatchEnvelope}
        />
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Actions", exact: true }));
    await expect.element(page.getByRole("menuitem", { name: "Restart segment…" })).toBeVisible();
    await expect
      .element(page.getByRole("menuitem", { name: "Exodus Current project" }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("menuitem", { name: "Leave folder" }))
      .not.toBeInTheDocument();

    await userEvent.hover(page.getByRole("menuitem", { name: "Restore segment" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Segment #1 (Personal)" }));
    expect(onDispatchEnvelope).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        command: SegmentRestoreCommand,
        expectedVersion: 5,
        payload: { botId: BOT_ID, bindingId: BIND_PROJECTLESS },
      }),
    );
  });

  it("centers one companion trigger and keeps project and segment actions clear as its pane shrinks", async () => {
    const container = document.createElement("div");
    container.style.width = "720px";
    const onOpenCompanion = vi.fn();
    const botName = "小林 · Field Research and Writing";
    const view = (replying: boolean) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <div {...resolveExodusThemeAttributes("ember")} data-timeline-source-status="ready">
          <ConversationHeader
            botId={BOT_ID}
            domainState={makeDomainState(PROJ_EXODUS, botName)}
            projects={[{ id: PROJ_EXODUS, title: "Research and Writing Workspace" }]}
            companionOpen
            companionStatus={replying ? "Replying" : <></>}
            onOpenCompanion={onOpenCompanion}
          />
        </div>
      </GTProvider>
    );
    await using screen = await render(view(true), { container, router: false });
    await document.fonts.ready;
    const header = screen.getByRole("banner").element();
    const subject = screen.getByRole("button", { name: botName, exact: true }).element();
    const portrait = subject.querySelector('[data-slot="neighbor-avatar"]')!;
    const caption = subject.querySelector('[data-slot="companion-island-caption"]')!;
    const status = subject.querySelector('[data-slot="companion-island-status"]')!;
    const project = screen.getByRole("button", { name: /Project context/ }).element();
    const menu = screen.getByRole("button", { name: "Actions" }).element();
    expect(subject.getAttribute("aria-pressed")).toBe("true");
    expect(subject.getAttribute("aria-describedby")).toBe(status.id);
    expect(status.textContent).toBe("Replying");
    expect(portrait.getBoundingClientRect().width).toBe(66);
    expect(portrait.getBoundingClientRect().height).toBe(66);
    expect(header.querySelector('[data-slot="conversation-header-companion"]')).toBeNull();
    for (const [width, actions] of [
      [720, 0],
      [320, 0],
      [320, 64],
    ] as const) {
      container.style.setProperty("--ex-activity-actions-width", actions + "px");
      container.style.width = width + "px";
      const bounds = header.getBoundingClientRect();
      const trigger = subject.getBoundingClientRect();
      expect(Math.abs(trigger.left + trigger.right - bounds.left - bounds.right)).toBeLessThan(1);
      expect(project.getBoundingClientRect().right).toBeLessThanOrEqual(trigger.left);
      expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(trigger.right);
      expect(status.clientWidth).toBeGreaterThan(0);
      expect(caption.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        portrait.getBoundingClientRect().bottom,
      );
      await screen.rerender(view(false));
      expect(status.textContent).toBe("");
      expect(header.getBoundingClientRect().bottom).toBe(bounds.bottom);
      await screen.rerender(view(true));
    }
    subject.focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpenCompanion).toHaveBeenCalledOnce();
    header.parentElement!.dataset.timelineSourceStatus = "valid-empty";
    expect(portrait.getBoundingClientRect().width).toBe(0);
    expect(subject.getBoundingClientRect().width).toBeGreaterThan(0);
  });

  it("keeps Bot identity readable before project context in a narrow conversation pane", async () => {
    const botName = "小林 · Field Research";
    const projectName = "Wholepage Visual QA Workspace";
    const onToggleCompanion = vi.fn();
    const container = document.createElement("div");
    container.style.width = "420px";
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(PROJ_EXODUS, botName)}
          projects={PROJECTS.map((project) =>
            project.id === PROJ_EXODUS ? { ...project, title: projectName } : project,
          )}
          onToggleCompanion={onToggleCompanion}
        />
      </GTProvider>,
      { container, router: false },
    );

    await document.fonts.ready;
    const header = screen.getByRole("banner").element();
    const subject = screen.getByRole("button", { name: botName, exact: true });
    const project = screen.getByRole("button", { name: `Project context: ${projectName}` });
    await expect.element(project).toHaveAttribute("aria-description", "/work/exodus");
    const botLabel = subject.element().querySelector('[data-slot="conversation-header-title"]')!;
    const projectLabel = project
      .element()
      .querySelector('[data-slot="conversation-header-project-name"]')!;
    expect(header.getBoundingClientRect().width).toBe(420);
    expect(botLabel.clientWidth).toBeGreaterThan(0);
    expect(botLabel.scrollWidth - botLabel.clientWidth).toBeLessThanOrEqual(1);
    expect(projectLabel.clientWidth).toBeGreaterThan(0);
    expect(projectLabel.scrollWidth).toBeGreaterThan(projectLabel.clientWidth);
    const narrowProjectLabelWidth = projectLabel.clientWidth;

    project.element().focus();
    await userEvent.keyboard("{ArrowDown}");
    const current = page.getByRole("menuitem", { name: `${projectName} Current project` });
    await expect.element(current).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(project).toHaveFocus();
    await subject.click();
    expect(onToggleCompanion).toHaveBeenCalledOnce();

    container.style.width = "620px";
    expect(header.getBoundingClientRect().width).toBe(620);
    expect(botLabel.scrollWidth - botLabel.clientWidth).toBeLessThanOrEqual(1);
    expect(projectLabel.clientWidth).toBeGreaterThan(narrowProjectLabelWidth);
  });

  it("uses one opaque project list with keyboard focus restoration in a narrow window", async () => {
    const attrs = Object.entries(resolveExodusThemeAttributes("ember"));
    const doc = document.documentElement;
    const previous = attrs.map(([key]) => [key, doc.getAttribute(key)] as const);
    const viewport = { width: innerWidth, height: innerHeight };
    for (const [key, value] of attrs) doc.setAttribute(key, value);
    try {
      await page.viewport(460, 480);
      await using screen = await render(
        <GTProvider locale="en" translations={{ en: {} }}>
          <ConversationHeader
            botId={BOT_ID}
            domainState={makeDomainState(PROJ_EXODUS)}
            projects={PROJECTS}
            onToggleCompanion={() => {}}
          />
          <div style={{ color: "#fff", background: "#000", minHeight: 320 }}>
            {"HIGH CONTRAST CONVERSATION TEXT ".repeat(70)}
          </div>
        </GTProvider>,
        { router: false },
      );

      function expectOpaque(locator: ReturnType<typeof page.getByRole>) {
        return expect
          .poll(() => {
            const menu = locator.query();
            if (!menu) return null;
            const css = getComputedStyle(menu);
            const pixel = document.createElement("canvas").getContext("2d");
            if (!pixel) return null;
            pixel.fillStyle = "transparent";
            pixel.fillStyle = css.backgroundColor;
            pixel.fillRect(0, 0, 1, 1);
            return {
              alpha: pixel.getImageData(0, 0, 1, 1).data[3],
              filter: css.backdropFilter,
              opacity: css.opacity,
            };
          })
          .toEqual({ alpha: 255, filter: "none", opacity: "1" });
      }

      const trigger = screen.getByRole("button", { name: "Project context: Exodus" });
      trigger.element().focus();
      await userEvent.keyboard("{ArrowDown}");
      const menu = page.getByRole("menu");
      const current = page.getByRole("menuitem", { name: "Exodus Current project" });
      const restricted = page.getByRole("menuitem", { name: "Restricted Requires project access" });
      await expect.element(current).toHaveFocus();
      await expect.element(restricted).toBeVisible();
      expect(menu.elements()).toHaveLength(1);
      await expectOpaque(menu);
      const bounds = menu.element().getBoundingClientRect();
      expect(bounds.left).toBeGreaterThanOrEqual(0);
      expect(bounds.right).toBeLessThanOrEqual(innerWidth);
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(restricted).toHaveFocus();
      await userEvent.keyboard("{Escape}");
      await expect.element(menu).not.toBeInTheDocument();
      await expect.element(trigger).toHaveFocus();

      // A focused project option has its own description tooltip. Escape dismisses
      // it with the owning menu, so the same trigger can be opened again.
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(current).toHaveFocus();
      await expect
        .poll(() => document.querySelector('[data-slot="tooltip-popup"]')?.textContent)
        .toContain("/work/exodus");
      await userEvent.keyboard("{Escape}");
      await expect.element(menu).not.toBeInTheDocument();
      await expect.element(trigger).toHaveFocus();
    } finally {
      await page.viewport(viewport.width, viewport.height);
      for (const [key, value] of previous) {
        if (value === null) doc.removeAttribute(key);
        else doc.setAttribute(key, value);
      }
    }
  });

  it("handles restart dialog clean error recovery and summary confirmation dispatch", async () => {
    const summaryCard = decodeRestartCard({
      kind: "restart_summary_confirmation",
      conversationId: CONV_ID,
      botId: BOT_ID,
      sourceBindingId: BIND_PROJECT,
      sourceThreadId: "thread-2",
      projectId: PROJ_EXODUS,
      compactionId: CompactionId.make("compact-9"),
      compactionSummaryPreview: "Carry forward design notes",
      constituentSources: [{ sourceId: SourceId.make("src-1"), revision: Revision.make(1) }],
      recentTurnCount: 4,
      explicitSources: [{ sourceId: SourceId.make("src-pinned"), revision: Revision.make(1) }],
      hasBlockedSources: true,
      blockedReason: "Secret source withheld",
      defaultMode: "with_summary",
    });

    let callIndex = 0;
    const onDispatchEnvelope = vi.fn(async (envelope: CommandEnvelope): Promise<CommandReceipt> => {
      callIndex += 1;
      if (envelope.command === SegmentRestartCommand && envelope.payload.mode === "clean") {
        return {
          receiptId: ReceiptId.make("rcpt-err"),
          requestId: RequestId.make("req-err"),
          command: SegmentRestartCommand,
          createdAt: timestamp,
          outcome: {
            kind: "error" as const,
            error: {
              _tag: "version_conflict" as const,
              expectedVersion: 5,
              actualVersion: 6,
            },
          },
        };
      }
      if (envelope.command === SegmentRestartCommand && envelope.payload.mode === "with_summary") {
        return {
          receiptId: ReceiptId.make("rcpt-card"),
          requestId: RequestId.make("req-card"),
          command: SegmentRestartCommand,
          createdAt: timestamp,
          outcome: {
            kind: "success" as const,
            value: summaryCard,
          },
        };
      }
      return makeSwitchedReceipt(envelope.command, PROJ_EXODUS);
    });

    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConversationHeader
          botId={BOT_ID}
          domainState={makeDomainState(PROJ_EXODUS)}
          projects={PROJECTS}
          onToggleCompanion={() => {}}
          onDispatchEnvelope={onDispatchEnvelope}
          createRequestId={() => `req-${callIndex + 1}`}
        />
      </GTProvider>,
      { router: false },
    );

    await userEvent.click(screen.getByRole("button", { name: "Actions", exact: true }));
    await userEvent.click(page.getByRole("menuitem", { name: "Restart segment…" }));

    // Mode A fails with version_conflict and stays open with explicit error alert.
    await userEvent.click(page.getByRole("button", { name: "Restart cleanly" }));
    await expect.element(page.getByRole("alert")).toBeInTheDocument();
    expect(page.getByRole("dialog").query()).not.toBeNull();

    // Switch to Mode B, load confirmation card, toggle recent history off, and confirm.
    await userEvent.click(page.getByRole("radio", { name: /Continue with segment summary/i }));
    await expect.element(page.getByText("Carry forward design notes")).toBeInTheDocument();
    await expect.element(page.getByText("Secret source withheld")).toBeInTheDocument();
    const estimate = page.getByText(
      "Estimated handoff · 1 source · 1 pinned source · 4 recent turns",
      {
        exact: true,
      },
    );
    await expect.element(estimate).toBeVisible();

    await userEvent.click(page.getByRole("switch", { name: "Include recent conversation turns" }));
    await expect
      .element(
        page.getByText(
          "Estimated handoff · 1 source · 1 pinned source · Recent turns not included",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect.element(estimate).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Continue with summary" }));

    expect(onDispatchEnvelope).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: SegmentConfirmRestartSummaryCommand,
        expectedVersion: 5,
        payload: {
          botId: BOT_ID,
          sourceBindingId: BIND_PROJECT,
          compactionId: CompactionId.make("compact-9"),
          includeRecentHistory: false,
          explicitSources: [{ sourceId: SourceId.make("src-pinned"), revision: Revision.make(1) }],
        },
      }),
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});

it.each([
  {
    locale: "en",
    estimate: "Estimated handoff · 0 sources · 4 recent turns",
    omission: "Recent turns not included",
    empty: "No compaction summary yet.",
    continued: "Continued in new segment",
  },
  {
    locale: "zh",
    estimate: "预计交接 · 0 个来源 · 4 条近期对话",
    omission: "不带入近期对话轮次",
    empty: "暂无压缩摘要。",
    continued: "已在新对话段继续",
  },
] as const)("keeps the $locale handoff receipt separate from the estimates", async (labels) => {
  const card = decodeRestartCard({
    kind: "restart_summary_confirmation",
    conversationId: CONV_ID,
    botId: BOT_ID,
    sourceBindingId: BIND_PROJECT,
    sourceThreadId: "thread-2",
    projectId: PROJ_EXODUS,
    compactionId: null,
    compactionSummaryPreview: null,
    constituentSources: [],
    recentTurnCount: 4,
    explicitSources: [],
    hasBlockedSources: false,
    blockedReason: null,
    defaultMode: "with_summary",
  });
  function view(includeRecentHistory: boolean, confirmed: boolean) {
    return (
      <GTProvider locale={labels.locale} translations={{ en: {}, zh }}>
        <RestartSummaryConfirmationCard
          card={card}
          includeRecentHistory={includeRecentHistory}
          confirmed={confirmed}
          onConfirm={() => {}}
        />
      </GTProvider>
    );
  }
  await using screen = await render(view(true, false), { router: false });
  const estimate = screen.getByText(labels.estimate, { exact: true });
  await expect.element(estimate).toBeVisible();
  await screen.rerender(view(false, false));
  await expect.element(screen.getByText(labels.empty, { exact: true })).toBeVisible();
  await expect.element(estimate).not.toBeInTheDocument();
  await screen.rerender(view(false, true));
  const receipt = screen.getByRole("status");
  await expect.element(receipt.getByText(labels.continued, { exact: true })).toBeVisible();
  await expect.poll(() => receipt.element().textContent).toContain(labels.omission);
  expect(receipt.element().textContent).not.toMatch(/[0-9]/);
  await screen.rerender(view(true, true));
  await expect.element(receipt).toHaveTextContent(labels.continued);
  expect(receipt.element().textContent).not.toContain(labels.omission);
  expect(receipt.element().textContent).not.toMatch(/[0-9]/);
});

it("opens recent work under one Main portrait and restores focus on Escape", async () => {
  const handle = PopoverCreateHandle();
  const domain = makeDomainState(null);
  function Main() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <ConversationHeader
          botId={BOT_ID}
          projects={[]}
          domainState={domain}
          companionHandle={handle}
          companionStatus={<></>}
          companionOpen={open}
        />
        <RightDockCardHost
          handle={handle}
          align="center"
          alignOffset={0}
          popoverSideOffset={6}
          mode="popover"
          activeSlot={open ? "companion" : null}
          onOpenChange={setOpen}
          companionContent={
            <CompanionCard
              bot={{
                id: BOT_ID,
                displayName: "Lin",
                contextUsage: null,
                project: null,
                skills: [],
                persona: null,
                runningWorkers: [],
                recentWork: [{ id: "book", title: "Updated reading list" }],
              }}
              onOpenWorker={() => {}}
            />
          }
          inboxContent={null}
        />
      </>
    );
  }
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-timeline-source-status="ready">
        <Main />
      </div>
    </GTProvider>,
  );
  const trigger = screen.getByRole("button", { name: "Lin", exact: true });
  const before = screen.getByRole("banner").element().getBoundingClientRect().bottom;
  await trigger.click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText("Updated reading list")).toBeVisible();
  expect(
    dialog.element().querySelector('[data-slot="portrait-stage"]')?.getBoundingClientRect().width,
  ).toBe(0);
  expect(screen.getByRole("banner").element().getBoundingClientRect().bottom).toBeCloseTo(
    before,
    1,
  );
  await expect
    .poll(() => {
      const t = trigger.element().getBoundingClientRect();
      const d = dialog
        .element()
        .querySelector('[data-slot="floating-details-card"]')!
        .getBoundingClientRect();
      return d.top >= t.bottom && Math.abs(t.left + t.right - d.left - d.right) < 3;
    })
    .toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.element(trigger).toHaveFocus();
  await expect.element(trigger).toHaveAttribute("aria-pressed", "false");
});
