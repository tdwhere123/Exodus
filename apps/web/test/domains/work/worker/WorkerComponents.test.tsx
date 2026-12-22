import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { WorkerDelegationCard } from "~/domains/work/worker/WorkerDelegationCard";
import { WorkerDelegationStack } from "~/domains/work/worker/WorkerDelegationStack";
import { WorkerReadOnlyView } from "~/domains/work/worker/WorkerReadOnlyView";
import type { WorkerRuntimeRequest, WorkerStackItem } from "~/domains/work/worker/workerTypes";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function render(node: ReactNode) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

const identity = {
  title: "Verify stable sorting",
  dispatchedByName: "Lin",
  responsibleBotName: "Ada",
  responsibleBotPortraitSrc: "/ada-headshot.webp",
  modelLabel: "anthropic/claude-sonnet-5-5",
  workspaceCopyLabel: "Independent copy · feat/sort",
  onOpenWorkspaceCopy: () => {},
};

it("shows the temporary Worker identity, status and the workspace copy action", () => {
  const html = render(
    <WorkerDelegationCard {...identity} status="running" onOpenWorker={() => {}} />,
  );
  expect(html).toContain('data-size="sm"');
  expect(html).toContain('data-running="true"');
  expect(html).toContain('data-provider-mark="anthropic"');
  expect(html).toContain("by Lin");
  expect(html).toContain('aria-label="Open workspace copy: Independent copy · feat/sort"');
  expect(html).toContain('aria-label="Open Worker: Verify stable sorting"');
});

it.each([
  ["running", "Running", "Stop"],
  ["waiting_approval", "Waiting for approval", "Stop"],
  ["waiting_question", "Waiting for an answer", "Stop"],
  ["waiting_resource", "Waiting for host resources", "Stop"],
  ["failed", "Failed", "Retry"],
  ["cancelled", "Cancelled", "Retry"],
  ["unknown", "Checking status…", null],
  ["completed", "Completed", null],
] as const)("shows the %s status and its available action", (status, label, action) => {
  const html = render(
    <WorkerReadOnlyView
      {...identity}
      status={status}
      onBack={() => {}}
      onCancel={() => {}}
      onRetry={() => {}}
    />,
  );

  expect(html).toContain(`data-status="${status}">${label}</span>`);
  expect(html.includes("Stop</button>")).toBe(action === "Stop");
  expect(html.includes("Retry</button>")).toBe(action === "Retry");
});

it.each([
  ["Ada", "Dispatched by Ada"],
  ["Automation", "Dispatched by Automation · Responsible: Ada"],
])(
  "shows the dispatcher %s and adds the responsible Bot only when distinct",
  (dispatcher, subtitle) => {
    const html = render(
      <WorkerReadOnlyView
        {...identity}
        dispatchedByName={dispatcher}
        status="completed"
        onBack={() => {}}
      />,
    );

    expect(html).toContain(`data-slot="worker-meta">${subtitle}</p>`);
  },
);

it("shows the supplied reason when access to the origin is restricted", () => {
  const html = render(
    <WorkerReadOnlyView
      {...identity}
      status="completed"
      restrictedReason="The original conversation was archived."
      onBack={() => {}}
    />,
  );

  expect(html).toContain('data-slot="worker-restriction"');
  expect(html).toContain("The original conversation was archived.");
});

it("keeps the attributed Bot answer and human override history visible together", () => {
  const requests: readonly WorkerRuntimeRequest[] = [
    {
      id: "question",
      kind: "detail_question",
      status: "bot_answered",
      questions: [
        { id: "q", header: "", options: [], question: "Which empty state should we use?" },
      ],
      botAnswer: {
        botName: "Lin",
        portraitSrc: "/lin-headshot.webp",
        answer: "Use the existing state.",
      },
      userAnswers: [{ id: "previous", answer: "Keep the explanation short." }],
    },
  ];
  const html = render(
    <WorkerReadOnlyView
      {...identity}
      status="running"
      onBack={() => {}}
      requests={requests}
      onOverrideQuestion={() => {}}
      onApproveRequest={() => {}}
    />,
  );

  expect(html).toContain('data-slot="worker-qa-block"');
  expect(html).toContain("Answered by Lin · Not a permission grant");
  expect(html).toContain('data-slot="portrait-stage"');
  expect(html).toContain('src="/lin-headshot.webp"');
  expect(html).toContain("Use the existing state.");
  expect(html).toContain("Keep the explanation short.");
  expect(html).toContain("Add your override");
  expect(html).not.toContain("Requires your approval");
  expect(html).not.toContain("<form");
});

it("shows a question answer input and separates permission decisions from expired requests", () => {
  const requests: readonly WorkerRuntimeRequest[] = [
    {
      kind: "detail_question",
      id: "question",
      status: "awaiting_user",
      questions: [{ id: "q", header: "", options: [], question: "Which project?" }],
    },
    {
      kind: "permission_approval",
      id: "permission",
      status: "awaiting_user",
      scope: "Project access",
      projectName: "Notes",
      action: "Read files",
    },
    {
      kind: "permission_approval",
      id: "expired",
      status: "expired",
      scope: "Project access",
      action: "Write files",
    },
  ];
  const html = render(
    <WorkerReadOnlyView
      {...identity}
      status="waiting_approval"
      requests={requests}
      onBack={() => {}}
      onAnswerQuestion={() => {}}
      onApproveRequest={() => {}}
      onDenyRequest={() => {}}
    />,
  );
  expect(html.match(/<form/g)).toHaveLength(1);
  expect(html).toContain("Which project?");
  expect(html).toContain("Send answer");
  expect(html).toContain('data-slot="worker-approval-card"');
  expect(html).toContain("Requires your approval");
  expect(html).toContain("Project access");
  expect(html).toContain("Notes");
  expect(html).toContain("Read files");
  expect(html).toContain("Request expired");
  expect(html).not.toContain("<dl");
  expect(html.match(/>Approve<\/button>/g)).toHaveLength(1);
  expect(html.match(/>Deny<\/button>/g)).toHaveLength(1);
  expect(html).not.toContain("Add your override");
});

it("reuses ConversationToolTrace, ChatMarkdown, and the borderless read-only dock", () => {
  const props = {
    ...identity,
    brief: "Confirm **pinned contacts** stay first.",
    traceSummary: "Inspected 2 checks",
    durationLabel: "4s",
    onBack: () => {},
    onCancel: () => {},
    result: {
      summary: "Sorting is **stable**.",
      artifacts: [{ id: "report", label: "sort.md" }],
    },
    onOpenArtifact: () => {},
    onBringIntoConversation: () => {},
    steps: [
      {
        id: "check",
        kind: "command" as const,
        label: "Ran sort checks",
        monoOutput: "pass",
        status: "done" as const,
      },
    ],
  };

  const running = render(<WorkerReadOnlyView {...props} status="running" />);
  expect(running).toContain('data-size="sm"');
  expect(running).toContain('data-shape="circle"');
  expect(running).toContain('data-slot="worker-brief-bubble"');
  expect(running).toContain("<strong>pinned contacts</strong>");
  expect(running).toContain('data-slot="tool-trace"');
  expect(running).toContain("Inspected 2 checks");
  expect(running).toContain("4s");
  expect(running).toContain('aria-expanded="false"');
  expect(running).toContain('data-slot="worker-readonly-bar"');
  expect(running).not.toContain('data-ex-glass="surface"');
  expect(running).not.toContain('data-slot="worker-top-fade"');
  expect(running).not.toContain('data-slot="composer-veil"');
  expect(running).toContain("Dispatched by Lin · Responsible: Ada");
  expect(running).toContain("Read-only Worker view");
  expect(running).toContain("Stop");
  expect(running).not.toContain("<strong>stable</strong>");

  const completed = render(
    <WorkerReadOnlyView
      {...props}
      status="completed"
      traceSlot={<span>Composed work log</span>}
      changeCapsuleSlot={<div data-testid="worker-change-capsule">2 files changed</div>}
    />,
  );
  expect(completed).not.toContain("Stop");
  expect(completed).not.toContain('data-slot="tool-trace"');
  expect(completed).toContain("Composed work log");
  expect(completed).toContain('data-slot="worker-result-prose"');
  expect(completed).toContain("<strong>stable</strong>");
  expect(completed).toContain('data-testid="worker-change-capsule"');
  expect(completed).toContain("sort.md");
  expect(completed).toContain("Bring into conversation");
  expect(completed).not.toMatch(/<form|<textarea|contenteditable/i);
});

it.each(["unknown", "cancelled"] as const)(
  "shows a neutral trace for a Worker with %s status and recorded steps",
  (status) => {
    const html = render(
      <WorkerReadOnlyView
        {...identity}
        status={status}
        onBack={() => {}}
        steps={[{ id: "started", label: "Started sort checks" }]}
      />,
    );
    expect(html).toContain('data-slot="tool-trace-node" data-status="neutral"');
    expect(html).toContain("Work log");
  },
);

const workers: readonly WorkerStackItem[] = [
  { ...identity, id: "sort", status: "running", elapsedLabel: "4s", onOpenWorker: () => {} },
  {
    ...identity,
    id: "review",
    title: "Review files",
    modelLabel: "openai/gpt-6.2-astra",
    status: "waiting_approval",
    onOpenWorker: () => {},
  },
  {
    ...identity,
    id: "check",
    modelLabel: "google/gemini-4-neon",
    status: "failed",
    onOpenWorker: () => {},
  },
  { ...identity, id: "docs", status: "running", onOpenWorker: () => {} },
];

it("renders zero workers as empty and a single worker as a direct action", () => {
  expect(render(<WorkerDelegationStack workers={[]} />)).toBe("");
  const single = render(<WorkerDelegationStack workers={workers.slice(0, 1)} />);
  expect(single).toContain('data-slot="worker-open"');
  expect(single).not.toContain("aria-expanded");
  expect(single).toContain("4s");
});

it("collapses parallel workers with a bounded avatar stack and counted statuses", () => {
  const html = render(<WorkerDelegationStack workers={workers} elapsedLabel="7s" />);
  expect(html).toContain('aria-expanded="false"');
  expect(html).toContain("4 workers");
  expect(html.match(/data-slot="worker-avatar"/g)).toHaveLength(3);
  expect(html).toContain('data-provider-mark="anthropic"');
  expect(html).toContain('data-provider-mark="openai"');
  expect(html).toContain('data-provider-mark="google"');
  expect(html).not.toContain('<img src="/ada-headshot.webp"');
  expect(html).toContain(">+1<");
  expect(html).toContain("1 waiting for approval · 1 failed · 2 running");
  expect(html).toContain('data-tone="warning"');
  expect(html).toContain("7s");
  expect(html).not.toContain('data-slot="worker-open"');
});

it("puts requests first and only combines dispatchers with the same Bot identity", () => {
  const group = workers.map((worker) => ({
    ...worker,
    dispatcherBotId: "a",
    dispatchedByName: "Ada",
  }));
  const html = render(<WorkerDelegationStack workers={group} defaultExpanded />);
  expect(html).toContain("Ada delegated 4 workers");
  expect(html).not.toContain('data-slot="worker-delegation-by"');
  expect(html.indexOf("Review files")).toBeLessThan(html.indexOf(identity.title));
  const mixed = group.map((worker, index) =>
    index ? worker : { ...worker, dispatcherBotId: "b" },
  );
  expect(
    render(<WorkerDelegationStack workers={mixed} defaultExpanded />).match(
      /data-slot="worker-delegation-by"/g,
    ),
  ).toHaveLength(4);
});

it("reveals each worker when expanded and marks a settled group containing a failure", () => {
  const settled = workers.map((worker) => ({ ...worker, status: "failed" as const }));
  const html = render(<WorkerDelegationStack workers={settled} defaultExpanded />);
  expect(html).toContain('aria-expanded="true"');
  expect(html).toContain('data-settled="true"');
  expect(html).toContain('data-tone="danger"');
  expect(html).toContain('data-slot="hover-scatter-stack"');
  expect(html).toContain('data-shape="circle"');
  expect(html).toContain('data-slot="reveal-disclosure"');
  expect(html.match(/data-slot="worker-open"/g)).toHaveLength(4);
  expect(html).toContain("Review files");
});

it("uses calm info tone for running worker stacks and supports inline quick actions", () => {
  const runningOnly = workers
    .slice(0, 2)
    .map((worker) => ({ ...worker, status: "running" as const }));
  const stackHtml = render(<WorkerDelegationStack workers={runningOnly} elapsedLabel="48s" />);
  expect(stackHtml).toContain('data-tone="info"');
  expect(stackHtml).toContain("2 running");

  const cardHtml = render(
    <WorkerDelegationCard
      {...identity}
      status="waiting_approval"
      onOpenWorker={() => {}}
      quickActionLabel="Approve"
      onQuickAction={() => {}}
    />,
  );
  expect(cardHtml).toContain('data-shape="circle"');
  expect(cardHtml).toContain('data-slot="worker-quick-action"');
  expect(cardHtml).toContain('data-tone="warning"');
  expect(cardHtml).toContain(">Approve</button>");
});

it("renders loading, error, missing states and optional top banners inside WorkerReadOnlyView", () => {
  const loadingHtml = render(<WorkerReadOnlyView state="loading" onBack={() => {}} />);
  expect(loadingHtml).toContain('data-slot="worker-view"');
  expect(loadingHtml).toContain('data-state="loading"');
  expect(loadingHtml).toContain('aria-busy="true"');
  expect(loadingHtml).toContain("Loading Worker details");
  expect(loadingHtml).toContain("Back to origin");

  const errorHtml = render(<WorkerReadOnlyView state="error" onBack={() => {}} />);
  expect(errorHtml).toContain('data-state="error"');
  expect(errorHtml).toContain("Unable to load this Worker right now.");

  const missingHtml = render(<WorkerReadOnlyView state="missing" onBack={() => {}} />);
  expect(missingHtml).toContain('data-state="missing"');
  expect(missingHtml).toContain("This Worker is no longer available.");

  const bannerHtml = render(
    <WorkerReadOnlyView
      {...identity}
      status="unknown"
      onBack={() => {}}
      onCancel={() => {}}
      banners={{
        waitingResourceNotice: "Memory constrained",
        unknownOutcomeNotice: "Checking child process state.",
        showCancelAction: true,
        actionError: "Cancel timed out",
        actionStatus: "Copied reference",
      }}
    />,
  );
  expect(bannerHtml).toContain('data-slot="worker-banners"');
  expect(bannerHtml).toContain('data-slot="worker-resource-wait-notice"');
  expect(bannerHtml).toContain('data-slot="worker-unknown-outcome-notice"');
  expect(bannerHtml).toContain("Cancel Worker");
  expect(bannerHtml).toContain("Cancel timed out");
  expect(bannerHtml).toContain('data-slot="worker-feedback"');
  expect(bannerHtml).toContain("Copied reference");
  expect(bannerHtml).not.toContain("Checking status…");
  expect(bannerHtml).not.toContain("Worker outcome is unknown. Check status before retrying.");
  expect(render(<WorkerReadOnlyView {...identity} status="unknown" onBack={() => {}} />)).toContain(
    "Worker outcome is unknown. Check status before retrying.",
  );
});

it("renders optional inline feedback and error messages inside WorkerDelegationStack", () => {
  const singleWithFeedback = render(
    <WorkerDelegationStack workers={workers.slice(0, 1)} feedback="Added reference to draft." />,
  );
  expect(singleWithFeedback).toContain('data-slot="worker-delegation-group"');
  expect(singleWithFeedback).toContain('data-slot="worker-delegation-feedback"');
  expect(singleWithFeedback).toContain("Added reference to draft.");

  const stackWithFeedback = render(
    <WorkerDelegationStack workers={workers} feedback="Select a conversation first." />,
  );
  expect(stackWithFeedback).toContain('data-slot="worker-stack"');
  expect(stackWithFeedback).toContain("Select a conversation first.");

  const errorFeedback = render(
    <WorkerDelegationStack workers={[]} errorMessage="Unable to load delegated Workers." />,
  );
  expect(errorFeedback).toContain('role="alert"');
  expect(errorFeedback).toContain("Unable to load delegated Workers.");
});
