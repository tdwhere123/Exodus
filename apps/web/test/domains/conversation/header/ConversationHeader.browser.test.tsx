import {
  CompactionId,
  RestartSummaryConfirmationCardL1,
  SegmentConfirmRestartSummaryCommand,
  SegmentRestartCommand,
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
import { render } from "../../../render";
import { ConversationHeader } from "~/domains/conversation/header/ConversationHeader";
import type { HeaderProjectLike } from "~/domains/conversation/header/headerTypes";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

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

function makeDomainState(projectId: ProjectId | null) {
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
            name: "Lin",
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
    expect(screen.container.querySelector('[data-slot="conversation-header-menu"]')).toBeNull();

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
    await expect.element(page.getByRole("menuitem", { name: "Switch project" })).toBeVisible();
    await userEvent.hover(page.getByRole("menuitem", { name: "Switch project" }));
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
    await userEvent.click(page.getByRole("menuitem", { name: "Return to personal (no project)" }));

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

    await userEvent.click(screen.getByRole("button", { name: "Project context: Exodus" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Restart segment…" }));

    // Mode A fails with version_conflict and stays open with explicit error alert.
    await userEvent.click(page.getByRole("button", { name: "Restart cleanly" }));
    await expect.element(page.getByRole("alert")).toBeInTheDocument();
    expect(page.getByRole("dialog").query()).not.toBeNull();

    // Switch to Mode B, load confirmation card, toggle recent history off, and confirm.
    await userEvent.click(page.getByRole("radio", { name: /Continue with segment summary/i }));
    await expect.element(page.getByText("Carry forward design notes")).toBeInTheDocument();
    await expect.element(page.getByText("Secret source withheld")).toBeInTheDocument();

    await userEvent.click(page.getByRole("switch", { name: "Include recent conversation turns" }));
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
