import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ExecutionRuntimeRequest, ExecutionTurnItem } from "@exodus/contracts/execution";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  EnvironmentId,
  NodeId,
  RequestId,
  RunId,
  Revision,
  RuntimeRequestId,
  SourceId,
  ThreadId,
  TurnItemId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";

import type { WorkerDelegationStack } from "~/domains/work/worker/WorkerDelegationStack";
import type { WorkerReadOnlyView } from "~/domains/work/worker/WorkerReadOnlyView";
import {
  BIND_MAIN,
  BOT_LIN,
  CONV_MAIN,
  TEST_ISO_TS,
  makeConstrainedHostWait,
  makeWaitingResourceOperation,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerDelivery,
  makeWorkerItem,
} from "./workerTestFixtures";

let capturedStackProps: ComponentProps<typeof WorkerDelegationStack> | null = null;
let capturedReadOnlyProps: ComponentProps<typeof WorkerReadOnlyView> | null = null;

vi.mock("~/domains/work/worker/WorkerDelegationStack", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("~/domains/work/worker/WorkerDelegationStack")>();
  return {
    WorkerDelegationStack: (props: ComponentProps<typeof actual.WorkerDelegationStack>) => {
      capturedStackProps = props;
      return actual.WorkerDelegationStack(props);
    },
  };
});

vi.mock("~/domains/work/worker/WorkerReadOnlyView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/domains/work/worker/WorkerReadOnlyView")>();
  return {
    WorkerReadOnlyView: (props: ComponentProps<typeof actual.WorkerReadOnlyView>) => {
      capturedReadOnlyProps = props;
      return actual.WorkerReadOnlyView(props);
    },
  };
});

vi.mock("~/ui/useSurfaceTheme", () => ({
  useSurfaceTheme: () => ({
    theme: {
      appearance: "light" as const,
      canvas: "ember",
      ink: "neutral",
      paper: "warm",
      border: "subtle",
      font: "sans",
    },
    attachTheme: () => {},
  }),
}));

const { ConnectedWorkerDelegation, WorkerDelegationSurface } =
  await import("~/domains/work/worker/connected/ConnectedWorkerDelegation");
const { ConnectedWorkerLayerView, WorkerLayerSurface } =
  await import("~/domains/work/worker/connected/ConnectedWorkerLayerView");
const { acknowledgeWorkerUiDeliveredReceipts, acknowledgeWorkerUserViewedReceipt } =
  await import("~/domains/work/worker/connected/workerProjection");

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const DT_NOW = DateTime.makeUnsafe(TEST_ISO_TS);

beforeEach(() => {
  capturedStackProps = null;
  capturedReadOnlyProps = null;
});

describe("ConnectedWorkerDelegation and ConnectedWorkerLayerView", () => {
  it.each([
    ["changed", "View diff"],
    ["unchanged", "No file changes in turn"],
    ["unavailable", "File changes unavailable"],
  ] as const)(
    "shows the remote attempt's %s state without fetching contents",
    (remoteDiff, label) => {
      const workItemId = WorkItemId.make("remote-diff");
      const attempt = makeWorkerAttempt(workItemId, {
        targetEnvironmentId: EnvironmentId.make("receiver"),
        phase: "result_committed",
        terminalOutcome: "completed",
        runId: RunId.make("remote-run"),
        remoteDiff,
      });
      const html = render(
        <WorkerLayerSurface
          environmentId={EnvironmentId.make("controller")}
          domainState={{
            ...makeWorkerBaseDomainState(),
            workItems: { [workItemId]: makeWorkerItem({ workItemId, status: "completed" }) },
            workAttempts: { [attempt.attemptId]: attempt },
          }}
          workItemId={workItemId}
        />,
      );
      expect(html).toContain(label);
      expect(html).not.toContain("<pre");
    },
  );

  it("limits each Main row to its dispatch anchors even when turns share a binding", () => {
    const first = WorkItemId.make("first-worker");
    const second = WorkItemId.make("second-worker");
    const domainState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [first]: makeWorkerItem({ workItemId: first, title: "First task" }),
        [second]: makeWorkerItem({ workItemId: second, title: "Second task" }),
      },
      workAttempts: {
        [`att-${first}`]: makeWorkerAttempt(first),
        [`att-${second}`]: makeWorkerAttempt(second),
      },
    };
    const renderRow = (...ids: WorkItemId[]) =>
      render(
        <WorkerDelegationSurface
          domainState={domainState}
          conversationId={CONV_MAIN}
          bindingId={BIND_MAIN}
          anchors={ids.map((workItemId) => ({ workItemId }))}
        />,
      );

    const firstRow = renderRow(first);
    expect(firstRow).toContain("First task");
    expect(firstRow).not.toContain("Second task");
    expect(firstRow).not.toContain("worker-stack-trigger");
    const secondRow = renderRow(second);
    expect(secondRow).toContain("Second task");
    expect(secondRow).not.toContain("First task");
    expect(secondRow).not.toContain("worker-stack-trigger");
    expect(renderRow(first, second)).toContain("worker-stack-trigger");
    expect(renderRow()).toBe("");
  });

  it("requires an exact live delivery instead of the same-named file in the main copy", async () => {
    const workItemId = WorkItemId.make("isolated-worker");
    const artifact = {
      sourceId: SourceId.make(`worker-artifact:att-${workItemId}:README.md`),
      revision: Revision.make(3),
    };
    const environmentId = EnvironmentId.make("worker-host");
    const openResourceInTemporaryLayer = vi.fn(() => true);
    const readArtifact = vi
      .fn<NonNullable<ComponentProps<typeof WorkerLayerSurface>["readArtifact"]>>(
        async (target) => ({ ...target, environmentId }),
      )
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(async (target) => ({
        ...target,
        revision: Revision.make(4),
        environmentId,
      }))
      .mockImplementationOnce(async (target) => ({
        ...target,
        environmentId: EnvironmentId.make("other-host"),
      }))
      .mockImplementationOnce(async (target) => target);
    render(
      <WorkerLayerSurface
        readArtifact={readArtifact}
        environmentId={environmentId}
        domainState={{
          ...makeWorkerBaseDomainState(),
          workItems: {
            [workItemId]: makeWorkerItem({
              workItemId,
              status: "completed",
              artifacts: [artifact],
            }),
          },
          workAttempts: { [`att-${workItemId}`]: makeWorkerAttempt(workItemId) },
        }}
        workItemId={workItemId}
        spaceStore={{ openResourceInTemporaryLayer, popTemporaryLayer: vi.fn() }}
      />,
    );
    capturedReadOnlyProps?.onOpenArtifact?.(`${artifact.sourceId}@2`);
    expect(openResourceInTemporaryLayer).not.toHaveBeenCalled();
    expect(readArtifact).not.toHaveBeenCalled();
    for (const result of ["denied", "stale", "wrong host", "missing host"]) {
      await capturedReadOnlyProps?.onOpenArtifact?.(`${artifact.sourceId}@3`);
      expect(openResourceInTemporaryLayer, result).not.toHaveBeenCalled();
    }
    await capturedReadOnlyProps?.onOpenArtifact?.(`${artifact.sourceId}@3`);
    expect(openResourceInTemporaryLayer).toHaveBeenCalledExactlyOnceWith({
      kind: "artifact",
      artifactId: `${artifact.sourceId}@3`,
      ...artifact,
      workItemId,
      environmentId,
    });
  });

  it("updates delegation in place without incrementing Main unread and inserts draft reference without mutating activeTarget", () => {
    const workId = WorkItemId.make("work-inline");
    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");

    const runningState: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workId]: makeWorkerItem({ workItemId: workId, status: "running" }) },
      workAttempts: {
        [`att-${workId}`]: makeWorkerAttempt(workId, { runId: RunId.make("running-work-fixture") }),
      },
    };

    const inspected: WorkItemId[] = [];
    const runningHtml = render(
      <WorkerDelegationSurface
        domainState={runningState}
        conversationId={CONV_MAIN}
        interactionStore={store}
        onInspectWorker={(id) => inspected.push(id)}
      />,
    );
    expect(runningHtml).toContain("Verify sorting");
    expect(runningHtml).toContain("Running");
    expect(runningState.conversationReadStates[CONV_MAIN]?.unreadCount).toBe(0);

    const completedState: DomainProjectionState = {
      ...runningState,
      workItems: {
        [workId]: makeWorkerItem({
          workItemId: workId,
          status: "completed",
          version: EntityVersion.make(3),
        }),
      },
      workDeliveries: { [`del-${workId}`]: makeWorkerDelivery(workId) },
    };

    const completedHtml = render(
      <WorkerDelegationSurface
        domainState={completedState}
        conversationId={CONV_MAIN}
        interactionStore={store}
        onInspectWorker={(id) => inspected.push(id)}
      />,
    );
    expect(completedHtml.match(/data-slot="worker-delegation"/g)).toHaveLength(1);
    expect(completedHtml).not.toContain('data-slot="connected-worker-delegation"');
    expect(completedHtml).not.toContain('data-slot="connected-worker-feedback"');
    expect(completedHtml).toContain("Completed");
    expect(completedHtml).toContain("Bring into conversation");
    expect(completedState.conversationReadStates[CONV_MAIN]?.unreadCount).toBe(0);

    expect(capturedStackProps?.workers).toHaveLength(1);
    capturedStackProps!.workers[0]!.onQuickAction?.();
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_MAIN });
    expect(store.getDraft(CONV_MAIN)?.selection).toMatchObject({
      resource: { kind: "background-work", filter: { workItemId: workId } },
      label: "Verify sorting",
    });

    capturedStackProps!.workers[0]!.onOpenWorker();
    expect(inspected).toEqual([workId]);
  });

  it("emits work.markUserViewed once for an unviewed outcome with zero model calls and inserts draft only", () => {
    const workId = WorkItemId.make("work-done");
    const delivery = makeWorkerDelivery(workId);
    const commands: CommandEnvelope[] = [];
    const dispatch = (envelope: CommandEnvelope) => {
      commands.push(envelope);
      return true;
    };
    const acknowledged = new Set<string>();

    expect(
      acknowledgeWorkerUserViewedReceipt({
        delivery,
        acknowledgedKeys: acknowledged,
        dispatchCommand: dispatch,
        createRequestId: () => RequestId.make("req-view-1"),
      }),
    ).toBe(true);
    expect(
      acknowledgeWorkerUserViewedReceipt({
        delivery,
        acknowledgedKeys: acknowledged,
        dispatchCommand: dispatch,
        createRequestId: () => RequestId.make("req-view-2"),
      }),
    ).toBe(false);

    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toBe("work.markUserViewed");
    expect(commands[0]?.payload).toMatchObject({ deliveryId: delivery.deliveryId });

    expect(
      acknowledgeWorkerUiDeliveredReceipts({
        deliveries: [delivery],
        acknowledgedKeys: new Set<string>(),
        dispatchCommand: dispatch,
        createRequestId: () => RequestId.make("req-ui-1"),
      }),
    ).toBe(1);
    expect(commands[1]?.command).toBe("work.markUiDelivered");

    const store = createInteractionTargetStore({ storage: null });
    store.setExplicitTarget({ conversationId: CONV_MAIN }, "user-select");
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [workId]: makeWorkerItem({
          workItemId: workId,
          status: "completed",
          result: { sourceId: SourceId.make("src-report"), revision: Revision.make(1) },
        }),
      },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
      workDeliveries: { [`del-${workId}`]: delivery },
    };

    const html = render(
      <WorkerLayerSurface
        domainState={state}
        workItemId={workId}
        interactionStore={store}
        dispatchCommand={dispatch}
        createRequestId={() => RequestId.make("req-bring")}
        onBack={() => {}}
      />,
    );
    expect(html).toContain('data-slot="worker-view"');
    expect(html).not.toContain('data-slot="connected-worker-layer"');
    expect(html).toContain("Bring into conversation");
    capturedReadOnlyProps!.onBringIntoConversation?.();
    expect(store.getActiveTarget()).toEqual({ conversationId: CONV_MAIN });
    expect(store.getDraft(CONV_MAIN)?.selection).toMatchObject({
      resource: { kind: "background-work", filter: { workItemId: workId } },
      label: "Verify sorting",
    });
    expect(commands).toHaveLength(2);
  });

  it("only offers a workspace link when the exact copy and its opener are known", () => {
    const workItemId = WorkItemId.make("work-copy");
    const attempt = makeWorkerAttempt(workItemId);
    const domainState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workItemId]: makeWorkerItem({ workItemId }) },
      workAttempts: { [attempt.attemptId]: attempt },
    };
    const onOpenWorkspaceCopy = vi.fn();
    for (const worktreePath of [null, "/copies/feature"]) {
      const html = render(
        <WorkerLayerSurface
          domainState={domainState}
          workItemId={workItemId}
          threadDetail={{ branch: "feature", worktreePath }}
          onOpenWorkspaceCopy={onOpenWorkspaceCopy}
          onBack={() => {}}
        />,
      );
      if (!worktreePath) {
        expect(html).toContain("Git branch");
        expect(capturedReadOnlyProps?.onOpenWorkspaceCopy).toBeUndefined();
      } else {
        expect(html).toContain("Open workspace copy");
        capturedReadOnlyProps?.onOpenWorkspaceCopy?.();
        expect(onOpenWorkspaceCopy).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ worktreePath }),
        );
      }
    }
  });

  it("renders waiting_resource host notice and allows cancelling while waiting", () => {
    const workId = WorkItemId.make("work-wait-res");
    const commands: CommandEnvelope[] = [];
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workId]: makeWorkerItem({ workItemId: workId, status: "open" }) },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
    };

    const html = render(
      <WorkerLayerSurface
        domainState={state}
        workItemId={workId}
        physicalResourceWait={makeConstrainedHostWait()}
        physicalResourceAdmission={{ operations: [makeWaitingResourceOperation(workId)] }}
        dispatchCommand={(envelope) => {
          commands.push(envelope);
          return true;
        }}
        createRequestId={() => RequestId.make("req-cancel-1")}
        onBack={() => {}}
      />,
    );

    expect(html).toContain('data-slot="worker-resource-wait-notice"');
    expect(html).toContain('data-slot="worker-location"');
    expect(html).toContain("Started in");
    expect(html).toContain("Unknown");
    expect(html).toContain("Low available host memory headroom");
    expect(html).toContain(">Stop</button>");

    capturedReadOnlyProps?.onCancel?.();
    expect(commands.map((command) => command.command)).toEqual(["work.cancel"]);
  });

  it("keeps an unconfirmed dispatch distinct from failure, blocks blind retry, and allows cancel", () => {
    const workId = WorkItemId.make("work-unknown");
    const commands: CommandEnvelope[] = [];
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: {
        [workId]: makeWorkerItem({
          workItemId: workId,
          status: "waiting",
          waitingReason: "unknown_outcome",
        }),
      },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId, { phase: "dispatch_unknown" }) },
    };

    const html = render(
      <WorkerLayerSurface
        domainState={state}
        workItemId={workId}
        dispatchCommand={(envelope) => {
          commands.push(envelope);
          return true;
        }}
        createRequestId={() => RequestId.make("req-cancel-2")}
        onBack={() => {}}
      />,
    );

    expect(html).toContain('data-slot="worker-unknown-outcome-notice"');
    expect(html).toContain("before allowing retry");
    expect(html).not.toContain(">Failed<");
    expect(html).not.toContain(">Retry</button>");
    expect(html).toContain("Cancel Worker");
    expect(capturedReadOnlyProps?.onRetry).toBeUndefined();

    capturedReadOnlyProps!.onCancel?.();
    expect(commands.map((command) => command.command)).toEqual(["work.cancel"]);
  });

  it("renders signed Bot-answered question attribution and dispatches user override", () => {
    const workId = WorkItemId.make("work-bot-qa");
    const rtReqId = RuntimeRequestId.make("rt-q-1");
    const commands: CommandEnvelope[] = [];
    const state: DomainProjectionState = {
      ...makeWorkerBaseDomainState(),
      workItems: { [workId]: makeWorkerItem({ workItemId: workId, status: "running" }) },
      workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
    };
    const runtimeRequest: ExecutionRuntimeRequest = {
      id: rtReqId,
      nodeId: NodeId.make("node-1"),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "resolved",
      responseCapability: { type: "message" },
      createdAt: DT_NOW,
      resolvedAt: DT_NOW,
      answers: { q1: "Keep current ordering." },
      answeredBy: { kind: "bot", botId: BOT_LIN },
    };
    const turnItem: ExecutionTurnItem = {
      id: TurnItemId.make("item-q1"),
      threadId: ThreadId.make(`thread-${workId}`),
      nodeId: NodeId.make("node-1"),
      runId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: DT_NOW,
      completedAt: DT_NOW,
      updatedAt: DT_NOW,
      type: "user_input_request",
      requestId: rtReqId,
      questions: [
        {
          id: "q1",
          header: "Ordering",
          question: "Should equal names keep insertion order?",
          options: [],
        },
      ],
    };

    const html = render(
      <WorkerLayerSurface
        domainState={state}
        workItemId={workId}
        threadDetail={{ runtimeRequests: [runtimeRequest], turnItems: [turnItem] }}
        dispatchCommand={(envelope) => {
          commands.push(envelope);
          return true;
        }}
        createRequestId={() => RequestId.make("req-override-1")}
        onBack={() => {}}
      />,
    );

    expect(html).toContain("Answered by Lin · Not a permission grant");
    expect(html).toContain("Keep current ordering.");

    capturedReadOnlyProps?.onOverrideQuestion?.(rtReqId, { q1: "Sort alphabetically instead." });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toBe("work.answerRuntimeRequest");
    expect(commands[0]?.payload).toMatchObject({
      workItemId: workId,
      runtimeRequestId: rtReqId,
      answeredBy: { kind: "user" },
      response: { kind: "user_input", answers: { q1: "Sort alphabetically instead." } },
    });
  });

  it("renders loading, error, and missing states through WorkerReadOnlyView without wrapper chrome", () => {
    const emptyState = makeWorkerBaseDomainState();
    const missingId = WorkItemId.make("work-missing");

    const loadingHtml = render(
      <WorkerLayerSurface
        domainState={emptyState}
        workItemId={missingId}
        status="loading"
        onBack={() => {}}
      />,
    );
    expect(loadingHtml).toContain('data-slot="worker-view"');
    expect(loadingHtml).toContain('data-state="loading"');
    expect(loadingHtml).not.toContain('data-slot="connected-worker-layer"');

    const errorHtml = render(
      <WorkerLayerSurface
        domainState={emptyState}
        workItemId={missingId}
        status="error"
        onBack={() => {}}
      />,
    );
    expect(errorHtml).toContain('data-state="error"');
    expect(errorHtml).not.toContain('data-slot="connected-worker-layer"');

    const missingHtml = render(
      <WorkerLayerSurface
        domainState={emptyState}
        workItemId={missingId}
        status="ready"
        onBack={() => {}}
      />,
    );
    expect(missingHtml).toContain('data-state="missing"');
    expect(missingHtml).not.toContain('data-slot="connected-worker-layer"');
  });

  it("exports ConnectedWorkerDelegation and ConnectedWorkerLayerView for shell mounting", () => {
    expect(ConnectedWorkerDelegation).toBeTypeOf("function");
    expect(ConnectedWorkerLayerView).toBeTypeOf("function");
  });
});
