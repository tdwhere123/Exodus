// @effect-diagnostics nodeBuiltinImport:off - verifies CSS token discipline and source hygiene.
import * as NodeFS from "node:fs";
import { foldDomainProjectionStream } from "@exodus/client-runtime/protocol/projection";
import { createInteractionTargetStore } from "@exodus/client-runtime/conversation/composer";
import {
  ForkAnchorL1,
  ForkBringBackConclusionCommand,
  ForkCreateSummaryContinuationCommand,
  ForkProjection,
  ForkUpdateModelOverrideCommand,
} from "@exodus/contracts/conversation";
import {
  AnchorId,
  BindingId,
  BotId,
  ConversationId,
  MessageId,
  PiModelSelection,
  ProjectId,
  ProviderInstanceId,
  ReceiptId,
  RequestId,
  Revision,
  RunId,
  SourceId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import {
  DomainProjectionStreamItem,
  ProjectionCursor,
} from "@exodus/contracts/protocol/projection";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock(import("~/ui/overlays/popover"), async (original) => ({
  ...(await original()),
  PopoverPopup: ({ children }) => <div>{children}</div>,
  PopoverTitle: ({ children }) => <h3>{children}</h3>,
}));

// Render Dialog portal contents directly inside Node SSR tests.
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
}));

import { projectConversationBranchHistory } from "~/domains/conversation/history/historyProjection";
import { RichContentHost } from "~/domains/conversation/rich-content/registry/RichContentHost";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import {
  ConnectedForkAnchorCard,
  createForkAnchorL1Registration,
} from "~/domains/conversation/fork/connected/ConnectedForkAnchorCard";
import {
  BringBackConclusionDialog,
  ConnectedForkLayerView,
  ForkFailureContinuationDialog,
  ForkLayerView,
  submitBringBackConclusion,
  submitForkModelOverride,
  submitForkSummaryContinuation,
} from "~/domains/conversation/fork/connected/ForkLayerView";
import {
  classifyForkCreateFailure,
  type ForkBringBackCandidate,
} from "~/domains/conversation/fork/connected/forkController";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const T0 = "2026-11-30T10:00:00.000Z";
const decodeStream = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const decodeCursor = Schema.decodeUnknownSync(ProjectionCursor);
const decodeFork = Schema.decodeUnknownSync(ForkProjection);
const decodeAnchor = Schema.decodeUnknownSync(ForkAnchorL1);

const BOT_ID = BotId.make("bot-lin");
const CONV_MAIN = ConversationId.make("conv-main");
const CONV_FORK = ConversationId.make("conv-fork-1");
const BIND_MAIN = BindingId.make("bind-main");
const BIND_FORK = BindingId.make("bind-fork-1");
const PROJ_A = ProjectId.make("proj-a");
const PROJ_B = ProjectId.make("proj-b");
const RUN_CUT = RunId.make("run-7");
const ANCHOR_ID = AnchorId.make("anchor-fork-1");
const DEFAULT_MODEL: PiModelSelection = {
  instanceId: ProviderInstanceId.make("pi-1"),
  model: "anthropic/sonnet-4",
  effort: "medium",
};
const OVERRIDE_MODEL: PiModelSelection = {
  instanceId: ProviderInstanceId.make("pi-2"),
  model: "openai/gpt-5",
  effort: "high",
};

function renderEn(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

it("keeps invalidated restored Fork history separate from native creation failure", () => {
  const initial = makeState();
  const binding = initial.bindings[BIND_FORK]!;
  const domainState = {
    ...initial,
    bindings: {
      ...initial.bindings,
      [BIND_FORK]: {
        ...binding,
        status: "invalidated" as const,
        invalidationReason: "bot_archived",
      },
    },
  };
  const html = renderEn(
    <ForkLayerView forkConversationId={CONV_FORK} domainState={domainState} onBack={() => {}} />,
  );
  expect(html).toContain("Read-only history");
  expect(html).toContain("Restoring its Bot does not reactivate this session.");
  expect(html).not.toContain("Continue with summary");
  expect(html).not.toContain("Native Fork failed");
});

it("replays the frozen conclusion after lost receipts, reload and edited inputs", async () => {
  const records = new Map<string, string>();
  const storage = {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => {
      records.set(key, value);
    },
    removeItem: (key: string) => {
      records.delete(key);
    },
  };
  const createRequestId = vi.fn(() => "req-frozen-conclusion");
  const inputs = {
    forkConversationId: CONV_FORK,
    citedSource: { sourceId: SourceId.make("main-reply:reply"), revision: Revision.make(1) },
    note: "Chosen excerpt",
    createRequestId,
  };
  const sent: unknown[] = [];
  const first = await submitBringBackConclusion({
    ...inputs,
    submissionStore: createInteractionTargetStore({ storage }),
    onDispatchEnvelope: async (envelope) => {
      sent.push(envelope);
      throw new Error("Connection lost");
    },
  });
  expect(first.ok).toBe(false);
  const recovered = createInteractionTargetStore({ storage });
  const result = await submitBringBackConclusion({
    ...inputs,
    note: "Changed while closed",
    submissionStore: recovered,
    onDispatchEnvelope: async (envelope) => {
      sent.push(envelope);
      return {
        requestId: envelope.requestId,
        receiptId: ReceiptId.make("receipt-frozen"),
        command: ForkBringBackConclusionCommand,
        createdAt: T0,
        outcome: {
          kind: "success",
          value: {
            kind: "brought_back",
            zeroWake: true,
            record: {
              bringBackId: "saved",
              forkConversationId: CONV_FORK,
              targetConversationId: CONV_MAIN,
              targetBindingId: BIND_MAIN,
              citedSource: inputs.citedSource,
              summaryText: inputs.note,
              createdSourceId: SourceId.make("saved-source"),
              createdAt: T0,
            },
          },
        },
      };
    },
  });
  expect(result.ok).toBe(true);
  expect(sent[1]).toEqual(sent[0]);
  expect(createRequestId).toHaveBeenCalledTimes(1);
  expect(recovered.getForkBringBackSubmission(CONV_FORK)).toBeUndefined();
});

function makeState(options?: {
  readonly status?: ForkProjection["status"];
  readonly modelOverride?: PiModelSelection | null;
}) {
  const status = options?.status ?? "active";
  const modelOverride =
    options?.modelOverride === undefined ? OVERRIDE_MODEL : options.modelOverride;
  const fork = decodeFork({
    forkConversationId: CONV_FORK,
    botId: BOT_ID,
    originConversationId: CONV_MAIN,
    originBindingId: BIND_MAIN,
    originThreadId: ThreadId.make("thread-main"),
    originCutRunId: RUN_CUT,
    originTurnItemId: TurnItemId.make("turn-4"),
    originDisplayOrder: 4,
    mode: "native_fork",
    projectId: PROJ_A,
    bindingId: BIND_FORK,
    threadId: ThreadId.make("thread-fork"),
    modelOverride,
    handoffId: null,
    title: "Investigate scheduler race",
    status,
    failureReason: status === "failed" ? "unprovable_session_boundary" : null,
    version: 2,
    createdAt: T0,
    updatedAt: T0,
  });

  return foldDomainProjectionStream([
    decodeStream({
      kind: "snapshot",
      page: 0,
      last: true,
      snapshot: {
        cursor: decodeCursor({ streamId: "stream-ui", sequence: 3 }),
        bots: [
          {
            botId: BOT_ID,
            name: "Lin",
            avatar: "lin",
            identityColor: "ember",
            defaultModel: DEFAULT_MODEL,
            lifecycle: "active",
            isMain: true,
            deletionBarrierAt: null,
            version: 1,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
        grants: [
          {
            botId: BOT_ID,
            projectId: PROJ_A,
            status: "active",
            revision: 1,
            createdAt: T0,
            updatedAt: T0,
          },
          {
            botId: BOT_ID,
            projectId: PROJ_B,
            status: "active",
            revision: 1,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
        conversations: [
          {
            conversationId: CONV_MAIN,
            kind: "main",
            botId: BOT_ID,
            version: 1,
            createdAt: T0,
            updatedAt: T0,
          },
          {
            conversationId: CONV_FORK,
            kind: "fork",
            botId: BOT_ID,
            version: 1,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
        bindings: [
          {
            bindingId: BIND_MAIN,
            conversationId: CONV_MAIN,
            botId: BOT_ID,
            kind: "bot_main",
            generation: 1,
            projectId: PROJ_A,
            threadId: ThreadId.make("thread-main"),
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: T0,
            updatedAt: T0,
          },
          {
            bindingId: BIND_FORK,
            conversationId: CONV_FORK,
            botId: BOT_ID,
            kind: "bot_fork",
            generation: 1,
            projectId: PROJ_A,
            threadId: ThreadId.make("thread-fork"),
            status: "valid",
            invalidationReason: null,
            version: 1,
            createdAt: T0,
            updatedAt: T0,
          },
        ],
        currentBindings: [],
        forks: [fork],
      },
    }),
  ]);
}

function makeAnchor(status: ForkAnchorL1["status"] = "active"): ForkAnchorL1 {
  return decodeAnchor({
    anchorId: ANCHOR_ID,
    conversationId: CONV_MAIN,
    bindingId: BIND_MAIN,
    threadId: ThreadId.make("thread-main"),
    turnItemId: TurnItemId.make("turn-4"),
    kind: "fork_cut_point",
    title: "Investigate scheduler race",
    projectId: PROJ_A,
    displayOrder: 4,
    anchoredAt: T0,
    forkConversationId: CONV_FORK,
    forkBindingId: BIND_FORK,
    forkThreadId: ThreadId.make("thread-fork"),
    botId: BOT_ID,
    forkProjectId: PROJ_A,
    originCutRunId: RUN_CUT,
    mode: "native_fork",
    status,
  });
}

describe("ForkLayerView, dialogs, and ConnectedForkAnchorCard", () => {
  it("keeps the Fork avatar and actions in one header and leaves model controls to the composer", () => {
    const html = renderEn(
      <ForkLayerView
        forkConversationId={CONV_FORK}
        domainState={makeState()}
        projects={[{ id: PROJ_A, title: "Exodus" }]}
        timelineSlot={<div data-testid="timeline-slot">Fork messages</div>}
        composerSlot={<div data-testid="composer-slot">Fork composer</div>}
        onBack={() => {}}
      />,
    );

    expect(html).toContain('data-slot="fork-layer-view"');
    expect(html.match(/data-slot="fork-header"/g)).toHaveLength(1);
    expect(html).not.toContain('data-slot="fork-layer-bar"');
    expect(html).not.toContain('data-slot="fork-layer-origin-back"');
    expect(html).toContain('data-slot="neighbor-avatar"');
    expect(html).toContain('data-slot="fork-details-trigger"');
    expect(html).toContain("Exodus");
    expect(html).not.toContain("Native branch");
    expect(html).toContain("Back to origin conversation");
    expect(html).not.toContain("Back to main");
    expect(html).toContain("Bring back conclusion");
    expect(html).not.toContain('data-slot="fork-layer-model-trigger"');
    expect(html).not.toContain("openai/gpt-5 (high)");
    expect(html).toContain("Fork messages");
    expect(html).toContain("Fork composer");
    expect(html).not.toContain(" title=");
  });

  it("keeps the configured model in details when the archived Fork composer is read-only", () => {
    const html = renderEn(
      <ForkLayerView
        forkConversationId={CONV_FORK}
        domainState={makeState({ status: "archived" })}
        composerSlot={<div>Archived composer</div>}
        onDispatchEnvelope={async () => undefined}
        onBack={() => {}}
      />,
    );
    expect(html).toContain("Fork model:");
    expect(html).toContain("openai/gpt-5 (high)");
    expect(html).not.toContain('data-slot="fork-layer-model-trigger"');
  });

  it("shows one editable conclusion with its destination and requires an accepted receipt", async () => {
    const candidates: readonly ForkBringBackCandidate[] = [
      {
        turnItemId: TurnItemId.make("turn-9"),
        messageId: MessageId.make("msg-9"),
        citedSource: { sourceId: SourceId.make("main-reply:msg-9"), revision: Revision.make(1) },
        excerpt: "Confirmed lock ordering resolves the deadlock.",
        createdAt: T0,
      },
    ];

    const html = renderEn(
      <BringBackConclusionDialog
        open={true}
        onOpenChange={() => {}}
        forkConversationId={CONV_FORK}
        botName="Lin"
        originLabel="Lin"
        domainState={makeState()}
        candidates={candidates}
        onDispatchEnvelope={async () => undefined}
      />,
    );

    expect(html).toContain('data-fork-dialog="bring-back"');
    expect(html).toContain("Origin conversation · Lin");
    expect(html).toContain("respond automatically");
    expect(html.split(candidates[0]!.excerpt)).toHaveLength(2);
    expect(html).not.toContain("main-reply:msg-9");

    const missingReceipt = await submitBringBackConclusion({
      domainState: makeState(),
      forkConversationId: CONV_FORK,
      citedSource: candidates[0]!.citedSource,
      note: "Confirmed fix.",
      onDispatchEnvelope: async () => undefined,
      createRequestId: () => "req-bb-none",
    });
    expect(missingReceipt.ok).toBe(false);

    const domainState = makeState();
    const accepted = await submitBringBackConclusion({
      domainState,
      forkConversationId: CONV_FORK,
      citedSource: candidates[0]!.citedSource,
      note: "Confirmed fix.",
      createRequestId: () => "req-bb-ok",
      onDispatchEnvelope: async (envelope) => {
        expect(envelope.command).toBe(ForkBringBackConclusionCommand);
        return {
          receiptId: ReceiptId.make("rcpt-bb"),
          requestId: RequestId.make("req-bb-ok"),
          command: ForkBringBackConclusionCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "brought_back",
              zeroWake: true,
              record: {
                bringBackId: "bb-1",
                forkConversationId: CONV_FORK,
                targetConversationId: CONV_MAIN,
                targetBindingId: BIND_MAIN,
                citedSource: candidates[0]!.citedSource,
                summaryText: "Confirmed fix.",
                createdSourceId: SourceId.make("fork-conclusion:bb-1"),
                createdAt: T0,
              },
            },
          },
        };
      },
    });
    expect(accepted.ok).toBe(true);
  });

  it("renders ForkFailureContinuationDialog and updates only Fork model override", async () => {
    const failedState = makeState({ status: "failed" });
    const failure = classifyForkCreateFailure(failedState.forks[CONV_FORK]);

    const bannerHtml = renderEn(
      <ForkLayerView forkConversationId={CONV_FORK} domainState={failedState} onBack={() => {}} />,
    );
    expect(bannerHtml).toContain('data-slot="fork-layer-failure-banner"');
    expect(bannerHtml).toContain("Continue with summary");

    const dialogHtml = renderEn(
      <ForkFailureContinuationDialog
        open={true}
        onOpenChange={() => {}}
        failure={failure}
        originConversationId={CONV_MAIN}
        originBindingId={BIND_MAIN}
        targetProjectId={PROJ_B}
        originProjectName="Exodus"
        targetProjectName="Ops"
        domainState={makeState()}
        onDispatchEnvelope={async () => undefined}
      />,
    );
    expect(dialogHtml).toContain('data-fork-dialog="failure"');
    expect(dialogHtml).toContain("Native Fork failed");
    expect(dialogHtml).toContain("Continue with summary");

    const contResult = await submitForkSummaryContinuation({
      domainState: makeState(),
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Ops branch",
      createRequestId: () => "req-cont-ok",
      onDispatchEnvelope: async (envelope) => {
        expect(envelope.command).toBe(ForkCreateSummaryContinuationCommand);
        return {
          receiptId: ReceiptId.make("rcpt-cont"),
          requestId: RequestId.make("req-cont-ok"),
          command: ForkCreateSummaryContinuationCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "created",
              fork: makeState().forks[CONV_FORK]!,
              binding: makeState().bindings[BIND_FORK]!,
              handoffId: null,
              droppedMixedSummary: false,
              summaryDroppedReason: null,
            },
          },
        };
      },
    });
    expect(contResult.ok).toBe(true);

    const activeState = makeState({ modelOverride: null });
    const overrideResult = await submitForkModelOverride({
      domainState: activeState,
      forkConversationId: CONV_FORK,
      modelOverride: OVERRIDE_MODEL,
      createRequestId: () => "req-ov-ui",
      onDispatchEnvelope: async (envelope) => {
        expect(envelope.command).toBe(ForkUpdateModelOverrideCommand);
        expect(envelope.payload).toMatchObject({
          forkConversationId: CONV_FORK,
          modelOverride: OVERRIDE_MODEL,
        });
        return {
          receiptId: ReceiptId.make("rcpt-ov"),
          requestId: RequestId.make("req-ov-ui"),
          command: ForkUpdateModelOverrideCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "updated",
              fork: makeState({ modelOverride: OVERRIDE_MODEL }).forks[CONV_FORK]!,
            },
          },
        };
      },
    });
    expect(overrideResult.ok).toBe(true);
    expect(activeState.bots[BOT_ID]?.defaultModel).toEqual(DEFAULT_MODEL);
  });

  it("mounts ConnectedForkAnchorCard inside RichContentHost and matches SmartBranchRail cut points", () => {
    const domainState = makeState();
    const anchor = makeAnchor();
    const branchHistory = projectConversationBranchHistory({
      conversationId: CONV_MAIN,
      ruler: null,
      loadedItems: [],
      projectionState: domainState,
      forkAnchors: [anchor],
    });

    const registry = createRichContentRegistry();
    registry.registerL1Card(createForkAnchorL1Registration({ domainState }));

    const html = renderEn(
      <RichContentHost
        registry={registry}
        blocks={[{ layer: "system", blockId: "l1-fork-1", card: anchor }]}
      />,
    );

    const railForkTurn = branchHistory.turns.find((turn) => turn.branchId === CONV_FORK);
    expect(railForkTurn).toBeDefined();
    expect(html).toContain('data-slot="connected-fork-anchor"');
    expect(html).toContain('data-slot="fork-anchor"');
    expect(html).toContain(`data-branch-rail-node-id="${railForkTurn?.id}"`);
    expect(html).toContain("Open branch");

    const failedAnchorHtml = renderEn(
      <ConnectedForkAnchorCard
        anchor={makeAnchor("failed")}
        domainState={makeState({ status: "failed" })}
        onContinueWithSummary={() => {}}
      />,
    );
    expect(failedAnchorHtml).toContain("Continue with summary");
  });

  it("keeps fork.css on --ex-* tokens, deletes fork-connected.css, and enforces web hygiene across connected files", () => {
    const dir = new URL("../../../../../src/domains/conversation/fork/connected/", import.meta.url);
    const forkDir = new URL("../../../../../src/domains/conversation/fork/", import.meta.url);
    const css = NodeFS.readFileSync(new URL("./fork.css", forkDir), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\(/i);
    expect(css).not.toMatch(/\bhsla?\(/i);
    expect(css).not.toMatch(/\boklch\(/i);
    expect(css).toContain("--ex-");
    expect(NodeFS.existsSync(new URL("./fork-connected.css", dir))).toBe(false);

    const files = NodeFS.readdirSync(dir).filter(
      (name) => !name.endsWith(".test.ts") && !name.endsWith(".test.tsx"),
    );
    for (const file of files) {
      const text = NodeFS.readFileSync(new URL(`./${file}`, dir), "utf8");
      const lines = text.split("\n").length;
      expect(lines, `${file} must stay below 550 lines`).toBeLessThan(550);
      expect(text).not.toContain("~/components/");
      expect(text).not.toContain("\u2014");
      expect(text).not.toMatch(/<[a-z][^>]*\btitle\s*=/);
    }
  });

  it("exports ConnectedForkLayerView for shell mounting", () => {
    expect(ConnectedForkLayerView).toBeTypeOf("function");
  });

  it("reuses the original requestId in submitForkSummaryContinuation across dropped/unknown replies and clears once confirmed", async () => {
    const pendingEnvelopes = new Map();
    let seq = 0;
    const createRequestId = () => "req-summary-c6-" + ++seq;
    const dispatchedIds: string[] = [];

    const first = await submitForkSummaryContinuation({
      domainState: makeState(),
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Ops branch",
      createRequestId,
      pendingEnvelopes,
      onDispatchEnvelope: async (envelope) => {
        dispatchedIds.push(envelope.requestId);
        throw new Error("socket dropped");
      },
    });
    expect(first.ok).toBe(false);
    expect(dispatchedIds).toEqual(["req-summary-c6-1"]);

    const second = await submitForkSummaryContinuation({
      domainState: makeState(),
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Ops branch",
      createRequestId,
      pendingEnvelopes,
      onDispatchEnvelope: async (envelope) => {
        dispatchedIds.push(envelope.requestId);
        return {
          receiptId: ReceiptId.make("rcpt-wrong"),
          requestId: RequestId.make("req-wrong"),
          command: ForkCreateSummaryContinuationCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "created",
              fork: makeState().forks[CONV_FORK]!,
              binding: makeState().bindings[BIND_FORK]!,
              handoffId: null,
              droppedMixedSummary: false,
              summaryDroppedReason: null,
            },
          },
        };
      },
    });
    expect(second.ok).toBe(false);
    expect(dispatchedIds).toEqual(["req-summary-c6-1", "req-summary-c6-1"]);

    const third = await submitForkSummaryContinuation({
      domainState: makeState(),
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Ops branch",
      createRequestId,
      pendingEnvelopes,
      onDispatchEnvelope: async (envelope) => {
        dispatchedIds.push(envelope.requestId);
        return {
          receiptId: ReceiptId.make("rcpt-ok"),
          requestId: envelope.requestId,
          command: ForkCreateSummaryContinuationCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "created",
              fork: makeState().forks[CONV_FORK]!,
              binding: makeState().bindings[BIND_FORK]!,
              handoffId: null,
              droppedMixedSummary: false,
              summaryDroppedReason: null,
            },
          },
        };
      },
    });
    expect(third.ok).toBe(true);
    expect(dispatchedIds).toEqual(["req-summary-c6-1", "req-summary-c6-1", "req-summary-c6-1"]);
    expect(pendingEnvelopes.size).toBe(0);

    const fourth = await submitForkSummaryContinuation({
      domainState: makeState(),
      originConversationId: CONV_MAIN,
      originBindingId: BIND_MAIN,
      targetProjectId: PROJ_B,
      title: "Ops branch",
      createRequestId,
      pendingEnvelopes,
      onDispatchEnvelope: async (envelope) => {
        dispatchedIds.push(envelope.requestId);
        return {
          receiptId: ReceiptId.make("rcpt-ok-2"),
          requestId: envelope.requestId,
          command: ForkCreateSummaryContinuationCommand,
          createdAt: T0,
          outcome: {
            kind: "success",
            value: {
              kind: "created",
              fork: makeState().forks[CONV_FORK]!,
              binding: makeState().bindings[BIND_FORK]!,
              handoffId: null,
              droppedMixedSummary: false,
              summaryDroppedReason: null,
            },
          },
        };
      },
    });
    expect(fourth.ok).toBe(true);
    expect(dispatchedIds).toEqual([
      "req-summary-c6-1",
      "req-summary-c6-1",
      "req-summary-c6-1",
      "req-summary-c6-2",
    ]);
  });
});
