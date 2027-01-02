import { CompactionId, RestartSummaryConfirmationCardL1 } from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  EnvironmentId,
  ProjectGrantRequestId,
  ProjectId,
  ReceiptId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import { selectBotPresence } from "@exodus/client-runtime/bot";
import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const { useQuietThreadShells } = vi.hoisted(() => ({ useQuietThreadShells: vi.fn() }));
vi.mock("~/environments/entities", () => ({ useQuietThreadShells, useProjects: () => [] }));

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
import { submitProjectGrantConfirm } from "~/domains/conversation/header/ProjectGrantConfirmDialog";
import { MainConversationStatus } from "~/domains/conversation/header/MainConversationStatus";
import { neighborActivity, useMainBotPresence } from "~/domains/relations/avatar/neighborPresence";
import {
  createRestartSummaryConfirmationL1Registration,
  RestartSegmentDialog,
  RestartSummaryConfirmationCard,
} from "~/domains/conversation/header/RestartSegmentDialog";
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
  it("reports only the current Main binding in this environment and preserves unknown state", () => {
    const environmentId = EnvironmentId.make("local");
    const domainState = makeDomainState(PROJ_EXODUS);
    const shell = {
      environmentId,
      id: ThreadId.make("thread-2"),
      updatedAt: timestamp,
      runtime: { status: "running", activeRunId: "run-1" },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
    };
    function Status({ projectionReady = true }: { projectionReady?: boolean }) {
      const presence = useMainBotPresence(environmentId, domainState, BOT_ID, projectionReady);
      return (
        <MainConversationStatus
          environmentId={environmentId}
          domainState={domainState}
          botId={BOT_ID}
          presence={presence}
          projectionReady={projectionReady}
        />
      );
    }
    const renderStatus = () => renderEn(<Status />);
    useQuietThreadShells.mockReturnValue([
      { ...shell, id: ThreadId.make("thread-1") },
      { ...shell, environmentId: EnvironmentId.make("remote") },
    ]);
    expect(renderStatus()).toBe('<span data-presence-state="unknown">Unknown</span>');
    expect(renderEn(<Status projectionReady={false} />)).toBe(
      '<span data-presence-state="loading">Loading conversation state…</span>',
    );
    useQuietThreadShells.mockReturnValue([shell]);
    expect(renderStatus()).toBe(
      '<span data-presence-state="active" data-replying="true">Replying<span data-slot="activity-breath-line" aria-hidden="true"></span></span>',
    );
    useQuietThreadShells.mockReturnValue([{ ...shell, hasPendingApprovals: true }]);
    expect(renderStatus()).toBe('<span data-presence-state="waiting">Waiting</span>');
    useQuietThreadShells.mockReturnValue([
      { ...shell, runtime: { status: "failed", activeRunId: null } },
    ]);
    expect(renderStatus()).toBe('<span data-presence-state="failed">Last turn failed</span>');
    useQuietThreadShells.mockReturnValue([
      { ...shell, runtime: { status: "idle", activeRunId: null } },
    ]);
    expect(renderStatus()).toBe("");
  });

  it("maps only credible activity to the portrait and never animates unread as replying", () => {
    const domainState = makeDomainState(PROJ_EXODUS);
    const environmentId = EnvironmentId.make("local");
    const shell = {
      environmentId,
      id: ThreadId.make("thread-2"),
      updatedAt: timestamp,
      runtime: { status: "running", activeRunId: "run-1" },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
    };
    function Portrait({ ready = true }: { ready?: boolean }) {
      const presence = useMainBotPresence(environmentId, domainState, BOT_ID, ready);
      return <div data-activity={neighborActivity(presence) ?? "static"} />;
    }
    useQuietThreadShells.mockReturnValue([shell]);
    expect(renderEn(<Portrait />)).toContain('data-activity="thinking"');
    expect(renderEn(<Portrait ready={false} />)).toContain('data-activity="static"');
    useQuietThreadShells.mockReturnValue([{ ...shell, hasPendingApprovals: true }]);
    expect(renderEn(<Portrait />)).toContain('data-activity="waiting"');
    useQuietThreadShells.mockReturnValue([{ ...shell, runtime: { status: "failed" } }]);
    expect(renderEn(<Portrait />)).toContain('data-activity="static"');
    useQuietThreadShells.mockReturnValue([]);
    expect(renderEn(<Portrait />)).toContain('data-activity="static"');
    useQuietThreadShells.mockReturnValue([{ ...shell, runtime: { status: "idle" } }]);
    expect(renderEn(<Portrait />)).toContain('data-activity="idle"');
    const unreadPresence = selectBotPresence({
      domainState,
      botId: BOT_ID,
      threads: [{ ...shell, runtime: { status: "idle", activeRunId: null } }],
      unreadCountsByBotId: { [BOT_ID]: 3 },
    })!;
    expect(unreadPresence.dimensions.unread).toEqual({ status: "known", count: 3 });
    expect(neighborActivity(unreadPresence, "neighbor")).toBe("idle");
    const workingPresence = {
      ...unreadPresence,
      dimensions: {
        ...unreadPresence.dimensions,
        backgroundWork: {
          ...unreadPresence.dimensions.backgroundWork,
          runningCount: 1,
          inProgress: true,
        },
      },
    };
    expect(neighborActivity(workingPresence, "main")).toBe("idle");
    expect(neighborActivity(workingPresence, "neighbor")).toBe("working");
  });

  it("keeps the project and segment triggers separate without duplicating search in Main", () => {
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
    expect(html).toContain('data-slot="conversation-header-project"');
    expect(html).toContain('data-projectless="true"');
    expect(html).toContain("Select project");
    expect(html).not.toContain('data-slot="conversation-header-search"');
    expect(html).toContain('data-slot="conversation-header-menu"');
    expect(html).toContain('<span class="sr-only">Actions</span>');
    expect(html).not.toContain("Attach project or manage segments");
    expect(html).toContain('data-slot="conversation-header-companion"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain(" title=");

    const sereneHtml = renderEn(
      <ConversationHeader
        botId={BOT_ID}
        domainState={makeDomainState(null)}
        projects={PROJECTS}
        companionOpen={false}
        onOpenCompanion={() => {}}
      />,
    );
    expect(sereneHtml).toMatch(/<button[^>]*data-slot="conversation-header-subject"/);
    expect(sereneHtml).not.toContain('data-slot="conversation-header-companion"');
  });

  it("keeps the full accessible identity but only the short name under a Bot portrait", () => {
    const html = renderEn(
      <ConversationHeader
        botId={BOT_ID}
        domainState={makeDomainState(null)}
        projects={PROJECTS}
        companionOpen={false}
        onOpenCompanion={() => {}}
        companionStatus={<span />}
        subject={{ kind: "bot", name: "小满 · 周末读书会与日常随笔的整理搭档" }}
      />,
    );
    expect(html).toContain('aria-label="小满 · 周末读书会与日常随笔的整理搭档"');
    expect(html).toContain('data-slot="conversation-header-title">小满</span>');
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
    expect(summaryHtml).toContain('data-slot="restart-summary-pad"');
    expect(summaryHtml).toContain("Earlier findings about routing boundaries");
    expect(summaryHtml).toContain("1 source");
    expect(summaryHtml).toContain("1 pinned source");
    expect(summaryHtml).toContain("2 recent turns");
    expect(summaryHtml).not.toContain('data-slot="badge"');
    expect(summaryHtml).toContain("Some sources cannot be carried over");
    expect(summaryHtml).toContain("Restricted file excluded from handoff");
    expect(summaryHtml).toContain("Include recent conversation turns");
    expect(summaryHtml).toContain("Continue with summary");

    const standaloneHtml = renderEn(
      <RestartSummaryConfirmationCard card={card} onConfirm={() => {}} />,
    );
    expect(standaloneHtml).toContain('data-standalone="true"');
    expect(standaloneHtml).toContain('data-slot="restart-summary-header"');
    expect(standaloneHtml).not.toContain('data-slot="restart-summary-icon-badge"');
    expect(standaloneHtml).toContain("Continue with segment summary");
    expect(standaloneHtml).toContain("1 source");
    expect(standaloneHtml).toContain("1 pinned source");
    expect(standaloneHtml).toContain("2 recent turns");
    expect(createRestartSummaryConfirmationL1Registration().validate(card)).toBe(true);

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

  it("consumes resumedSegmentBindingId on pending project grant approval without double-dispatching segment.switch", async () => {
    const resumedBindingId = BindingId.make("bind-resumed-1");
    const dispatches: Array<{ readonly command: string }> = [];
    const onDispatchEnvelope = vi.fn(async (envelope: { readonly command: string }) => {
      dispatches.push(envelope);
      return {
        _tag: "Success" as const,
        value: {
          requestId: RequestId.make("req-approve-1"),
          receiptId: ReceiptId.make("rcpt-approve-1"),
          command: "access.approveProjectGrantRequest" as const,
          createdAt: timestamp,
          outcome: {
            kind: "success" as const,
            value: {
              resumedSegmentBindingId: resumedBindingId,
            },
          },
        },
      };
    });

    const result = await submitProjectGrantConfirm({
      blocker: {
        kind: "grantRequired",
        botId: BOT_ID,
        projectId: PROJ_UNGRANTED,
        conversationId: CONV_ID,
        currentBindingId: BIND_PROJECTLESS,
        pendingRequest: {
          requestId: ProjectGrantRequestId.make("pgr-1"),
          botId: BOT_ID,
          projectId: PROJ_UNGRANTED,
          conversationId: CONV_ID,
          targetKind: "main_project_switch",
          workItemId: null,
          status: "pending",
          reason: null,
          version: EntityVersion.make(2),
          createdAt: timestamp,
          updatedAt: timestamp,
          decidedAt: null,
        },
      },
      domainState: makeDomainState(null),
      access: "work",
      grantReason: "Approve project access",
      onDispatchEnvelope,
      createRequestId: () => "req-approve-1",
    });

    expect(result).toEqual({ kind: "completed", resumedSegmentBindingId: resumedBindingId });
    expect(onDispatchEnvelope).toHaveBeenCalledTimes(1);
    expect(dispatches.map((entry) => entry.command)).toEqual(["access.approveProjectGrantRequest"]);
    expect(dispatches[0]).toMatchObject({ payload: { access: "work" } });
  });

  it("classifies direct grant partial failure when grant succeeds but segment.switch conflicts", async () => {
    let callCount = 0;
    const onDispatchEnvelope = vi.fn(async (envelope: { readonly command: string }) => {
      callCount += 1;
      if (envelope.command === "bot.project.grant") {
        return {
          _tag: "Success" as const,
          value: {
            requestId: RequestId.make("req-grant-1"),
            receiptId: ReceiptId.make("rcpt-grant-1"),
            command: "bot.project.grant" as const,
            createdAt: timestamp,
            outcome: { kind: "success" as const, value: {} },
          },
        };
      }
      return {
        _tag: "Success" as const,
        value: {
          requestId: RequestId.make("req-switch-1"),
          receiptId: ReceiptId.make("rcpt-switch-1"),
          command: "segment.switchProject" as const,
          createdAt: timestamp,
          outcome: {
            kind: "error" as const,
            error: { _tag: "version_conflict" as const },
          },
        },
      };
    });

    const result = await submitProjectGrantConfirm({
      blocker: {
        kind: "grantRequired",
        botId: BOT_ID,
        projectId: PROJ_UNGRANTED,
        conversationId: CONV_ID,
        currentBindingId: BIND_PROJECTLESS,
        pendingRequest: null,
      },
      domainState: makeDomainState(null),
      grantReason: "Direct grant",
      onDispatchEnvelope,
      createRequestId: () => `req-${callCount + 1}`,
    });

    expect(onDispatchEnvelope).toHaveBeenCalledTimes(2);
    expect(result.kind).toBe("switch_failed");
    if (result.kind === "switch_failed") {
      expect(result.message).toContain("Project access was granted");
      expect(result.message).not.toContain("Could not grant project access");
    }
  });
});
