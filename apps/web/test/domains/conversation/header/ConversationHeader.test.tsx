import { CompactionId, RestartSummaryConfirmationCardL1 } from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

// Render Dialog portal contents directly in Node SSR assertions.
vi.mock("~/ui/overlays/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div data-dialog-open="true">{children}</div> : null,
  DialogPopup: ({
    children,
    showCloseButton: _showCloseButton,
    ...props
  }: {
    children: ReactNode;
    showCloseButton?: boolean;
  }) => <div {...props}>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <header>{children}</header>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogPanel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <footer>{children}</footer>,
  DialogClose: ({ render }: { render: ReactNode }) => <>{render}</>,
}));

import {
  ConnectedConversationHeader,
  ConversationHeader,
} from "~/domains/conversation/header/ConversationHeader";
import { RestartSegmentDialog } from "~/domains/conversation/header/RestartSegmentDialog";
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

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

describe("ConversationHeader", () => {
  it("hides the project pill completely when projectless and keeps header chrome minimal", () => {
    const html = renderEn(
      <ConversationHeader
        botId={BOT_ID}
        domainState={makeDomainState(null)}
        projects={PROJECTS}
        companionOpen={false}
        onToggleCompanion={() => {}}
        onOpenSearch={() => {}}
      />,
    );

    expect(html).toContain('data-slot="conversation-header"');
    expect(html).toContain('data-slot="conversation-header-subject"');
    expect(html).toContain("Lin");
    expect(html).not.toContain('data-slot="conversation-header-project"');
    expect(html).toContain('data-slot="conversation-header-search"');
    expect(html).toContain('data-slot="conversation-header-menu"');
    expect(html).toContain('data-slot="conversation-header-companion"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain(" title=");
  });

  it("renders the project capsule when bound to a project and exposes companion toggle state", () => {
    const html = renderEn(
      <ConversationHeader
        botId={BOT_ID}
        domainState={makeDomainState(PROJ_EXODUS)}
        projects={PROJECTS}
        companionOpen
        onToggleCompanion={() => {}}
        onOpenSearch={() => {}}
      />,
    );

    expect(html).toContain('data-slot="conversation-header-project"');
    expect(html).toContain("Exodus");
    expect(html).toContain('aria-label="Project context: Exodus"');
    expect(html).toContain('aria-pressed="true"');
  });

  it("supports custom backCrumb and contextSlot without leaking project pill", () => {
    const html = renderEn(
      <ConversationHeader
        subject={{ kind: "fork", name: "Branch analysis" }}
        backCrumb={{ label: "Lin", onClick: () => {} }}
        contextSlot={<span data-testid="custom-context">Read only</span>}
        onToggleCompanion={() => {}}
      />,
    );

    expect(html).toContain('data-slot="conversation-header-back"');
    expect(html).toContain("Lin");
    expect(html).toContain("Branch analysis");
    expect(html).toContain('data-testid="custom-context"');
    expect(html).not.toContain('data-slot="conversation-header-project"');
  });

  it("renders RestartSegmentDialog clean restart vs summary confirmation with blocked warning", () => {
    const card = decodeRestartCard({
      kind: "restart_summary_confirmation",
      conversationId: CONV_ID,
      botId: BOT_ID,
      sourceBindingId: BIND_PROJECT,
      sourceThreadId: "thread-2",
      projectId: PROJ_EXODUS,
      compactionId: CompactionId.make("compact-1"),
      compactionSummaryPreview: "Earlier findings about routing boundaries",
      constituentSources: [{ sourceId: "src-1", revision: 1 }],
      recentTurnCount: 2,
      explicitSources: [{ sourceId: "src-2", revision: 1 }],
      hasBlockedSources: true,
      blockedReason: "Restricted file excluded from handoff",
      defaultMode: "with_summary",
    });

    const summaryHtml = renderEn(
      <RestartSegmentDialog
        open
        onOpenChange={() => {}}
        botId={BOT_ID}
        botName="Lin"
        projectName="Exodus"
        expectedVersion={EntityVersion.make(5)}
        summaryCard={card}
      />,
    );

    expect(summaryHtml).toContain("Restart conversation segment");
    expect(summaryHtml).toContain("Clean restart");
    expect(summaryHtml).toContain("Continue with segment summary");
    expect(summaryHtml).toContain("Earlier findings about routing boundaries");
    expect(summaryHtml).toContain("1 source");
    expect(summaryHtml).toContain("1 pinned source");
    expect(summaryHtml).toContain("2 recent turns");
    expect(summaryHtml).toContain("Some sources cannot be carried over");
    expect(summaryHtml).toContain("Restricted file excluded from handoff");
    expect(summaryHtml).toContain("Include recent conversation turns");
    expect(summaryHtml).toContain("Continue with summary");

    const cleanHtml = renderEn(
      <RestartSegmentDialog
        open
        onOpenChange={() => {}}
        botId={BOT_ID}
        botName="Lin"
        expectedVersion={EntityVersion.make(5)}
      />,
    );

    expect(cleanHtml).toContain("Restart cleanly");
    expect(cleanHtml).not.toContain('data-slot="restart-summary-card"');
  });

  it("exports ConnectedConversationHeader for shell mounting", () => {
    expect(ConnectedConversationHeader).toBeTypeOf("function");
  });
});
