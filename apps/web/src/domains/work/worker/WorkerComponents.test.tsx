import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { WorkerDelegationCard } from "./WorkerDelegationCard";
import { WorkerReadOnlyView } from "./WorkerReadOnlyView";
import type { WorkerRuntimeRequest } from "./workerTypes";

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
  workspaceCopyLabel: "Independent copy · feat/sort",
  onOpenWorkspaceCopy: () => {},
};

it("shows the temporary Worker identity, status and the workspace copy action", () => {
  const html = render(
    <WorkerDelegationCard {...identity} status="running" onOpenWorker={() => {}} />,
  );
  expect(html).toContain('data-size="sm"');
  expect(html).toContain('data-running="true"');
  expect(html).toContain("Temporary Worker · Dispatched by Lin");
  expect(html).toContain('aria-label="Open workspace copy: Independent copy · feat/sort"');
  expect(html).toContain("Inspect");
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
      question: "Which empty state should we use?",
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

  expect(html).toContain("Answered by Lin · Not a permission grant");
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
      question: "Which project?",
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
  expect(html).toContain("Submit answer");
  expect(html).toContain("Requires your approval");
  expect(html).toContain("Read files");
  expect(html).toContain("Request expired");
  expect(html.match(/>Approve<\/button>/g)).toHaveLength(1);
  expect(html.match(/>Deny<\/button>/g)).toHaveLength(1);
  expect(html).not.toContain("Add your override");
});

it("switches from running controls to result actions and stays read-only", () => {
  const props = {
    ...identity,
    onBack: () => {},
    onCancel: () => {},
    result: { summary: "Sorting is stable.", artifacts: [{ id: "report", label: "sort.md" }] },
    onOpenArtifact: () => {},
    onBringIntoConversation: () => {},
    steps: [{ id: "check", label: "Ran sort checks", monoOutput: "pass" }],
  };

  const running = render(<WorkerReadOnlyView {...props} status="running" />);
  expect(running).toContain('data-size="md"');
  expect(running).toContain("Dispatched by Lin · Responsible: Ada");
  expect(running).toContain("Read-only Worker view");
  expect(running).toContain("Work log");
  expect(running).toContain('aria-expanded="false"');
  expect(running).toContain("Stop");
  expect(running).not.toContain("Sorting is stable.");

  const completed = render(
    <WorkerReadOnlyView {...props} status="completed" traceSlot={<span>Composed work log</span>} />,
  );
  expect(completed).not.toContain("Stop");
  expect(completed).not.toContain("Work log");
  expect(completed).toContain("Composed work log");
  expect(completed).toContain("Sorting is stable.");
  expect(completed).toContain("sort.md");
  expect(completed).toContain("Bring into conversation");
  expect(completed).not.toMatch(/<form|<textarea|contenteditable/i);
});
