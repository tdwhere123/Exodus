import {
  BotId,
  ConversationId,
  RequestId,
  RunAttemptId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { PausedQueueBar, ResourceWaitBanner } from "~/domains/interaction/queue/PausedQueueBar";
import { ComposerQueueSection } from "~/domains/interaction/queue/ComposerQueueSection";
import { QueuedItemsDrawer } from "~/domains/interaction/queue/QueuedItemsDrawer";
import type {
  ConversationQueueState,
  QueuedConversationItem,
} from "~/domains/interaction/queue/queueTypes";

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

function render(node: ReactNode, locale = "en") {
  return renderToStaticMarkup(
    <GTProvider locale={locale} translations={{ en: {}, zh: {} }}>
      {node}
    </GTProvider>,
  );
}

const pausedQueue = { isPaused: true, pauseVersion: 8, heldCount: 2 };
const queuedItem = {
  runId: RunId.make("queued-run"),
  revision: 3,
  text: "Queued message text",
  status: "queued",
  hasEditableText: true,
  hasOutputSchema: false,
  canSteer: true,
  attachmentsCount: 0,
} satisfies QueuedConversationItem;
const state = {
  scope: { kind: "main", botId: BotId.make("bot") },
  queuedItems: [queuedItem],
  activeRun: {
    runId: RunId.make("current-run"),
    attemptVersion: RunAttemptId.make("attempt"),
    canSteer: true,
  },
  pausedQueue: { ...pausedQueue, isPaused: false },
  resourceWait: null,
} satisfies ConversationQueueState;
const resourceWait = {
  status: "constrained",
  containment: "host_only",
  memoryDomain: "host_mem_available",
  freshnessStatus: "fresh",
  availableBytes: 100,
  totalBytes: 1000,
  limitingHeadroomBytes: 50,
  cpuUtilization: 0.95,
  cpuQuotaPercent: null,
  trackedProcessCount: 2,
} satisfies NonNullable<ConversationQueueState["resourceWait"]>;

const pauseProps = { pausedQueue, onResume: () => {}, onClear: () => {} };
const dispositionProps = {
  dispositionPromptOpen: true,
  dispositionPauseVersion: 8,
  onDisposition: () => {},
  onCancelDisposition: () => {},
} as const;
const drawerProps: ComponentProps<typeof QueuedItemsDrawer> = {
  state,
  openQuestionCount: 0,
  onEdit: () => {},
  onCancel: () => {},
  onPromoteToSteer: () => {},
};

it("attaches the paused queue and offers resume and clear", () => {
  const html = render(<PausedQueueBar {...pauseProps} />);
  expect(html).toContain('data-slot="queue-status"');
  expect(html).not.toContain('data-slot="composer-banner-attachment"');
  expect(html).toContain("Queue paused · 2 queued");
  expect(html).toContain(">Resume</button>");
  expect(html).toContain(">Clear</button>");
  expect(html).not.toContain('disabled=""');
});

it("shows two explicit choices and cancel in the send disposition prompt", () => {
  const html = render(<PausedQueueBar {...pauseProps} {...dispositionProps} />);
  expect(html).toContain(">Resume &amp; send</button>");
  expect(html).toContain(">Clear &amp; send</button>");
  expect(html).toContain(">Cancel</button>");
  expect(html).not.toContain('disabled=""');
  expect(html).not.toContain(">Clear</button>");
});

it("blocks both choices when the current pause differs from the displayed prompt version", () => {
  const html = render(
    <PausedQueueBar {...pauseProps} {...dispositionProps} dispositionPauseVersion={7} />,
  );
  expect(html.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  expect(html).toContain('role="alert"');
  expect(html).toContain("The queue changed");
});

it("disables controls while the action is pending or its outcome is unknown", () => {
  const pending = render(<PausedQueueBar {...pauseProps} inFlight />);
  expect(pending).toContain('aria-busy="true"');
  expect(pending).toContain("Waiting for server confirmation…");
  expect(pending.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  const unknown = render(<PausedQueueBar {...pauseProps} failure={{ kind: "unknown" }} />);
  expect(unknown.match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  expect(unknown).toContain("Waiting for the host");
  const rejected = render(<PausedQueueBar {...pauseProps} failure={{ kind: "error" }} />);
  expect(rejected).toContain("could not be completed");
  expect(rejected).not.toContain('disabled=""');
});

it("delegates non-English locales to gt-react instead of manual locale branching", () => {
  const paused = render(<PausedQueueBar {...pauseProps} />, "zh");
  expect(paused).toContain("Queue paused · 2 queued");
  expect(paused).toContain(">Resume</button>");
  expect(paused).toContain(">Clear</button>");
  const prompt = render(<PausedQueueBar {...pauseProps} {...dispositionProps} />, "zh");
  expect(prompt).toContain(">Resume &amp; send</button>");
  expect(prompt).toContain(">Clear &amp; send</button>");
  expect(prompt).toContain(">Cancel</button>");
});

it("shows memory, CPU, or stale telemetry in an independent informational banner", () => {
  const constrained = render(
    <>
      <PausedQueueBar {...pauseProps} pausedQueue={{ ...pausedQueue, isPaused: false }} />
      <ResourceWaitBanner resourceWait={resourceWait} />
    </>,
  );
  expect(constrained).not.toContain("Queue paused");
  expect(constrained).toContain('data-slot="queue-status"');
  expect(constrained).toContain("Waiting for host resources");
  expect(constrained).toContain("Memory headroom 5%");
  expect(constrained).toContain("CPU utilization 95%");
  const stale = render(
    <>
      <PausedQueueBar {...pauseProps} />
      <ResourceWaitBanner resourceWait={{ ...resourceWait, status: "stale" }} />
    </>,
  );
  expect(stale).toContain("Queue paused");
  expect(stale).toContain('data-slot="queue-status"');
  expect(stale).toContain("Host telemetry is stale");
  expect(stale).not.toContain("Waiting for host resources");
  expect(stale).not.toContain("Memory headroom");
  expect(render(<ResourceWaitBanner resourceWait={{ ...resourceWait, status: "healthy" }} />)).toBe(
    "",
  );
});

it("does not put an environment resource banner above an idle, running, or manually paused queue", () => {
  const ready = { ...state, activeRun: null, resourceWait };
  const constrainedQueue = (queueState: ConversationQueueState, queueAuthoritative = true) =>
    render(
      <ComposerQueueSection
        queueState={queueState}
        queueAuthoritative={queueAuthoritative}
        inFlight={false}
        queueFailure={undefined}
        pendingRunIds={undefined}
        itemFailures={new Map()}
        openQuestionCount={0}
        activeDispositionPrompt={null}
        createRequestId={() => RequestId.make("queue-action")}
        onDispatchAction={vi.fn()}
        onDisposition={vi.fn()}
        onCancelDisposition={vi.fn()}
      />,
    );

  expect(constrainedQueue(ready)).toContain("Waiting for host resources");
  expect(
    constrainedQueue({ ...ready, resourceWait: { ...resourceWait, status: "stale" } }),
  ).toContain("Host telemetry is stale");
  for (const queue of [
    { ...ready, queuedItems: [] },
    { ...ready, activeRun: state.activeRun },
    { ...ready, pausedQueue },
    { ...ready, queuedItems: [{ ...queuedItem, status: "starting" as const }] },
  ]) {
    expect(constrainedQueue(queue)).not.toContain("Waiting for host resources");
    expect(
      constrainedQueue({ ...queue, resourceWait: { ...resourceWait, status: "stale" } }),
    ).not.toContain("Host telemetry is stale");
  }
  expect(constrainedQueue(ready, false)).not.toContain("Waiting for host resources");
});

it("collapses multiple pending rows and excludes a run that has started", () => {
  const extra = { ...queuedItem, runId: RunId.make("next-run"), text: "Next queued message" };
  const started = {
    ...queuedItem,
    runId: RunId.make("started-run"),
    text: "Started message",
    status: "starting",
  } as const;
  const html = render(
    <QueuedItemsDrawer
      {...drawerProps}
      state={{ ...state, queuedItems: [queuedItem, extra, started] }}
    />,
  );
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("Queued messages (2)");
  expect(html).not.toContain("Next queued message");
  expect(html).not.toContain("Started message");
  expect(
    render(<QueuedItemsDrawer {...drawerProps} state={{ ...state, queuedItems: [started] }} />),
  ).toBe("");
});

it("shows attached messages and limits only text editing", () => {
  const item = { ...queuedItem, attachmentsCount: 1, hasEditableText: false };
  const html = render(
    <QueuedItemsDrawer {...drawerProps} state={{ ...state, queuedItems: [item] }} />,
  );
  expect(html).toContain('data-slot="queue-status"');
  expect(html).toContain(queuedItem.text);
  expect(html).toContain('aria-label="Attachments: 1"');
  expect(html).toContain(">Edit</button>");
  expect(html).toContain(">Cancel queued item</button>");
  expect(html).toContain(">Steer</button>");
  expect(html).toMatch(/<button[^>]* disabled=""[^>]*>Edit<\/button>/);
  expect(html.match(/<button[^>]* disabled=""/g)).toHaveLength(1);
  expect(html).toContain("Only plain-text messages can be edited before they start.");
});

it("explains edit restrictions and honors row-level pending and native conflicts", () => {
  const structured = render(
    <QueuedItemsDrawer
      {...drawerProps}
      state={{ ...state, queuedItems: [{ ...queuedItem, hasOutputSchema: true, canSteer: false }] }}
    />,
  );
  expect(structured).toMatch(/<button[^>]* disabled=""[^>]*>Edit<\/button>/);
  expect(structured).toContain("structured output schema");
  const pending = render(
    <QueuedItemsDrawer
      {...drawerProps}
      openQuestionCount={1}
      pendingRunIds={new Set([queuedItem.runId])}
      failures={new Map([[queuedItem.runId, { kind: "conflict", reason: "version_conflict" }]])}
    />,
  );
  expect(pending.match(/<button[^>]* disabled=""/g)).toHaveLength(3);
  expect(pending).toContain("Answer the question");
  expect(pending).toContain("The queue changed");
});

it("hides promote if the active run cannot steer, enables Fork actions, and requires a reorder capability", () => {
  const main = render(<QueuedItemsDrawer {...drawerProps} state={{ ...state, activeRun: null }} />);
  expect(main).toContain(">Edit</button>");
  expect(main).not.toContain(">Steer</button>");
  const fork = render(
    <QueuedItemsDrawer
      {...drawerProps}
      state={{ ...state, scope: { kind: "fork", forkConversationId: ConversationId.make("fork") } }}
    />,
  );
  expect(fork).toContain(queuedItem.text);
  expect(fork).toContain(">Edit</button>");
  expect(fork).toContain(">Steer</button>");
  expect(fork).toContain(">Cancel queued item</button>");

  const second: QueuedConversationItem = {
    ...queuedItem,
    runId: RunId.make("queued-2"),
    text: "Second queued item",
  };
  const multiState = { ...state, queuedItems: [queuedItem, second] };
  const singleUnsupported = render(
    <ComposerQueueSection
      queueState={{ ...state, pausedQueue }}
      queueAuthoritative
      inFlight={false}
      queueFailure={undefined}
      pendingRunIds={undefined}
      itemFailures={new Map()}
      openQuestionCount={0}
      activeDispositionPrompt={null}
      createRequestId={() => RequestId.make("queue-action")}
      onDispatchAction={vi.fn()}
      onDisposition={vi.fn()}
      onCancelDisposition={vi.fn()}
    />,
  );
  expect(singleUnsupported).not.toContain('data-slot="queue-reorder-up"');
  expect(singleUnsupported).not.toContain('data-slot="queue-reorder-down"');
  expect(singleUnsupported).toContain(">Edit</button>");
  expect(singleUnsupported).not.toContain(">Steer</button>");
  expect(singleUnsupported).toContain(">Cancel queued item</button>");
  expect(singleUnsupported).toContain(">Resume</button>");
  expect(singleUnsupported).toContain(">Clear</button>");

  const unsupported = render(
    <ComposerQueueSection
      queueState={{ ...multiState, pausedQueue }}
      queueAuthoritative
      inFlight={false}
      queueFailure={undefined}
      pendingRunIds={undefined}
      itemFailures={new Map()}
      openQuestionCount={0}
      activeDispositionPrompt={null}
      createRequestId={() => RequestId.make("queue-action")}
      onDispatchAction={vi.fn()}
      onDisposition={vi.fn()}
      onCancelDisposition={vi.fn()}
    />,
  );
  expect(unsupported).not.toContain('data-slot="queue-reorder-up"');
  expect(unsupported).not.toContain('data-slot="queue-reorder-down"');
  expect(unsupported).toContain("Queue paused · 2 queued");
  expect(unsupported).toContain('aria-expanded="false"');
  expect(unsupported).not.toContain("Queued messages (2)");
  expect(unsupported).toContain(">Resume</button>");
  expect(unsupported).toContain(">Clear</button>");
  const multi = render(
    <QueuedItemsDrawer {...drawerProps} state={multiState} onReorder={vi.fn()} defaultExpanded />,
  );
  expect(multi).toContain('data-slot="queue-reorder-up"');
  expect(multi).toContain('data-slot="queue-reorder-down"');
});
