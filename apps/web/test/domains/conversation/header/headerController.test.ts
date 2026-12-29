import {
  CompactionId,
  RestartSummaryConfirmationCardL1,
  SegmentConfirmRestartSummaryCommand,
  SegmentOpenNewCommand,
  SegmentRestartCommand,
  SegmentRestoreCommand,
  SegmentSwitchProjectCommand,
} from "@exodus/contracts/conversation";
import {
  BindingId,
  BotId,
  ConversationId,
  ProjectGrantRequestId,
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
import { describe, expect, it } from "vite-plus/test";

import {
  buildConfirmRestartSummaryPlan,
  buildOpenNewSegmentPlan,
  buildRestartSegmentPlan,
  buildRestoreSegmentPlan,
  buildSwitchProjectPlan,
  classifySegmentDispatchResult,
  getHeaderSearchShortcut,
  previewRestartSummaryCard,
  projectConversationHeaderState,
} from "~/domains/conversation/header/headerController";
import type { HeaderProjectLike } from "~/domains/conversation/header/headerTypes";

const timestamp = "2026-11-30T10:00:00.000Z";
const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeRestartCard = Schema.decodeSync(RestartSummaryConfirmationCardL1);

const BOT_ID = BotId.make("bot-lin");
const CONV_ID = ConversationId.make("conv-main");
const BIND_1 = BindingId.make("bind-1");
const BIND_2 = BindingId.make("bind-2");
const BIND_3 = BindingId.make("bind-3");
const PROJ_GRANTED = ProjectId.make("proj-exodus");
const PROJ_UNGRANTED = ProjectId.make("proj-restricted");
const PROJ_SCRATCH = ProjectId.make("proj-scratch");
const GRANT_REQ_ID = ProjectGrantRequestId.make("grant-req-1");

const SAMPLE_PROJECTS: readonly HeaderProjectLike[] = [
  { id: PROJ_GRANTED, title: "Exodus", workspaceRoot: "/work/exodus" },
  { id: PROJ_UNGRANTED, title: "Secret Repo", workspaceRoot: "/work/secret" },
  { id: PROJ_SCRATCH, title: "Scratch", isScratch: true },
];

function makeDomainState(options?: {
  readonly currentBindingId?: BindingId;
  readonly pointerVersion?: number;
  readonly includePendingGrantRequest?: boolean;
}) {
  const currentBindingId = options?.currentBindingId ?? BIND_2;
  const pointerVersion = options?.pointerVersion ?? 4;

  return foldDomainProjectionStream([
    decodeStreamItem({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-1", sequence: 12 }),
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
            projectId: PROJ_UNGRANTED,
            status: "revoked",
            revision: 1,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          {
            botId: BOT_ID,
            projectId: PROJ_GRANTED,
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
            bindingId: BIND_1,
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
            bindingId: BIND_2,
            conversationId: CONV_ID,
            botId: BOT_ID,
            kind: "bot_main",
            generation: 2,
            projectId: PROJ_GRANTED,
            threadId: ThreadId.make("thread-2"),
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: "2026-11-30T09:00:00.000Z",
            updatedAt: "2026-11-30T09:00:00.000Z",
          },
          {
            bindingId: BIND_3,
            conversationId: CONV_ID,
            botId: BOT_ID,
            kind: "bot_main",
            generation: 3,
            projectId: PROJ_GRANTED,
            threadId: ThreadId.make("thread-3"),
            status: "invalidated",
            invalidationReason: "model_incompatible",
            version: 2,
            createdAt: "2026-11-30T09:30:00.000Z",
            updatedAt: "2026-11-30T09:30:00.000Z",
          },
        ],
        currentBindings: [
          {
            scope: { kind: "conversation", conversationId: CONV_ID },
            bindingId: currentBindingId,
            version: pointerVersion,
            updatedAt: timestamp,
          },
        ],
        projectGrantRequests: options?.includePendingGrantRequest
          ? [
              {
                requestId: GRANT_REQ_ID,
                targetKind: "main_project_switch",
                botId: BOT_ID,
                projectId: PROJ_UNGRANTED,
                conversationId: CONV_ID,
                workItemId: null,
                status: "pending",
                reason: null,
                decidedAt: null,
                version: 1,
                createdAt: timestamp,
                updatedAt: timestamp,
              },
            ]
          : [],
      },
    }),
  ]);
}

describe("headerController", () => {
  it("projects projectless vs project-scoped state while filtering scratch projects", () => {
    const projectlessState = makeDomainState({ currentBindingId: BIND_1, pointerVersion: 2 });
    const projectlessView = projectConversationHeaderState({
      domainState: projectlessState,
      botId: BOT_ID,
      projects: SAMPLE_PROJECTS,
    });

    expect(projectlessView.isProjectless).toBe(true);
    expect(projectlessView.currentProject).toBeNull();
    expect(projectlessView.expectedVersion).toBe(2);
    expect(projectlessView.projectOptions.map((option) => option.projectId)).toEqual([
      PROJ_GRANTED,
      PROJ_UNGRANTED,
    ]);
    expect(projectlessView.restorableSegments.map((segment) => segment.bindingId)).toEqual([
      BIND_2,
    ]);

    const projectState = makeDomainState({ currentBindingId: BIND_2, pointerVersion: 4 });
    const projectView = projectConversationHeaderState({
      domainState: projectState,
      botId: BOT_ID,
      projects: SAMPLE_PROJECTS,
    });

    expect(projectView.isProjectless).toBe(false);
    expect(projectView.currentProject).toEqual({
      id: PROJ_GRANTED,
      title: "Exodus",
      workspaceRoot: "/work/exodus",
    });
    expect(projectView.restorableSegments.map((segment) => segment.bindingId)).toEqual([BIND_1]);
  });

  it("blocks unauthorized project switches with a structured grantRequired outcome", () => {
    const domainState = makeDomainState({
      currentBindingId: BIND_1,
      pointerVersion: 3,
      includePendingGrantRequest: true,
    });

    const outcome = buildSwitchProjectPlan({
      domainState,
      botId: BOT_ID,
      projectId: PROJ_UNGRANTED,
      requestId: "req-blocked",
    });

    expect(outcome).toMatchObject({
      kind: "grantRequired",
      botId: BOT_ID,
      projectId: PROJ_UNGRANTED,
      conversationId: CONV_ID,
      currentBindingId: BIND_1,
    });
    if (outcome.kind === "grantRequired") {
      expect(outcome.pendingRequest?.requestId).toBe(GRANT_REQ_ID);
    }
  });

  it("preserves location and the pointer version for explicit matter changes", () => {
    const domainState = makeDomainState({ currentBindingId: BIND_2, pointerVersion: 7 });
    for (const matterId of ["survey", null]) {
      const input = {
        domainState,
        botId: BOT_ID,
        projectId: PROJ_GRANTED,
        matterId,
        requestId: "req-matter",
      };
      expect(buildSwitchProjectPlan(input)).toMatchObject({
        kind: "envelope",
        envelope: {
          expectedVersion: 7,
          payload: { botId: BOT_ID, projectId: PROJ_GRANTED, matterId },
        },
      });
      expect(
        buildSwitchProjectPlan({ ...input, domainState: { ...domainState, bindings: {} } }),
      ).toMatchObject({ kind: "unavailable" });
    }
  });

  it("builds segment lifecycle command envelopes with pointer expectedVersion", () => {
    const domainState = makeDomainState({ currentBindingId: BIND_2, pointerVersion: 7 });

    const switchBack = buildSwitchProjectPlan({
      domainState,
      botId: BOT_ID,
      projectId: null,
      createNew: true,
      requestId: "req-switch-null",
    });
    expect(switchBack.kind).toBe("envelope");
    if (switchBack.kind === "envelope") {
      expect(switchBack.envelope.command).toBe(SegmentSwitchProjectCommand);
      expect(switchBack.envelope.expectedVersion).toBe(7);
      expect(switchBack.envelope.payload).toEqual({
        botId: BOT_ID,
        projectId: null,
        createNew: true,
      });
    }

    const openNew = buildOpenNewSegmentPlan({
      domainState,
      botId: BOT_ID,
      requestId: "req-open-new",
    });
    expect(openNew.kind).toBe("envelope");
    if (openNew.kind === "envelope") {
      expect(openNew.envelope.command).toBe(SegmentOpenNewCommand);
      expect(openNew.envelope.expectedVersion).toBe(7);
      expect(openNew.envelope.payload).toEqual({
        botId: BOT_ID,
        projectId: PROJ_GRANTED,
      });
    }

    const restore = buildRestoreSegmentPlan({
      domainState,
      botId: BOT_ID,
      bindingId: BIND_1,
      requestId: "req-restore",
    });
    expect(restore.kind).toBe("envelope");
    if (restore.kind === "envelope") {
      expect(restore.envelope.command).toBe(SegmentRestoreCommand);
      expect(restore.envelope.expectedVersion).toBe(7);
      expect(restore.envelope.payload).toEqual({
        botId: BOT_ID,
        bindingId: BIND_1,
      });
    }

    const restart = buildRestartSegmentPlan({
      domainState,
      botId: BOT_ID,
      mode: "clean",
      requestId: "req-restart",
    });
    expect(restart.kind).toBe("envelope");
    if (restart.kind === "envelope") {
      expect(restart.envelope.command).toBe(SegmentRestartCommand);
      expect(restart.envelope.expectedVersion).toBe(7);
      expect(restart.envelope.payload).toEqual({
        botId: BOT_ID,
        mode: "clean",
      });
    }

    const explicitSources = [{ sourceId: SourceId.make("src-pinned"), revision: Revision.make(2) }];
    const confirm = buildConfirmRestartSummaryPlan({
      domainState,
      botId: BOT_ID,
      sourceBindingId: BIND_2,
      compactionId: CompactionId.make("compact-1"),
      includeRecentHistory: false,
      explicitSources,
      requestId: "req-confirm",
    });
    expect(confirm.kind).toBe("envelope");
    if (confirm.kind === "envelope") {
      expect(confirm.envelope.command).toBe(SegmentConfirmRestartSummaryCommand);
      expect(confirm.envelope.expectedVersion).toBe(7);
      expect(confirm.envelope.payload).toEqual({
        botId: BOT_ID,
        sourceBindingId: BIND_2,
        compactionId: CompactionId.make("compact-1"),
        includeRecentHistory: false,
        explicitSources,
      });
    }
  });

  it("formats restart summary confirmation cards and classifies receipts", () => {
    const card = decodeRestartCard({
      kind: "restart_summary_confirmation",
      conversationId: CONV_ID,
      botId: BOT_ID,
      sourceBindingId: BIND_2,
      sourceThreadId: "thread-2",
      projectId: PROJ_GRANTED,
      compactionId: "compact-1",
      compactionSummaryPreview: "Verified architecture boundaries",
      constituentSources: [{ sourceId: "src-1", revision: 1 }],
      recentTurnCount: 3,
      explicitSources: [{ sourceId: "src-2", revision: 1 }],
      hasBlockedSources: true,
      blockedReason: "Private source excluded",
      defaultMode: "with_summary",
    });

    expect(previewRestartSummaryCard(card)).toEqual({
      sourceBindingId: BIND_2,
      projectId: PROJ_GRANTED,
      compactionId: CompactionId.make("compact-1"),
      compactionSummaryPreview: "Verified architecture boundaries",
      constituentSourceCount: 1,
      explicitSourceCount: 1,
      recentTurnCount: 3,
      hasBlockedSources: true,
      blockedReason: "Private source excluded",
      defaultMode: "with_summary",
    });

    const confirmationOutcome = classifySegmentDispatchResult({
      receiptId: ReceiptId.make("rcpt-1"),
      requestId: RequestId.make("req-1"),
      command: SegmentRestartCommand,
      createdAt: timestamp,
      outcome: { kind: "success", value: card },
    });
    expect(confirmationOutcome.kind).toBe("restartSummaryConfirmation");

    const conflictOutcome = classifySegmentDispatchResult({
      receiptId: ReceiptId.make("rcpt-2"),
      requestId: RequestId.make("req-2"),
      command: SegmentRestartCommand,
      createdAt: timestamp,
      outcome: {
        kind: "error",
        error: {
          _tag: "version_conflict",
          expectedVersion: 1,
          actualVersion: 2,
        },
      },
    });
    expect(conflictOutcome).toMatchObject({
      kind: "error",
      errorTag: "version_conflict",
    });

    expect(getHeaderSearchShortcut("MacIntel")).toBe("⌘F");
    expect(getHeaderSearchShortcut("Linux x86_64")).toBe("Ctrl+F");
  });
});
