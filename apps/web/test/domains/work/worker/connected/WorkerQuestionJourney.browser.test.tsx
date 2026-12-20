import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { WorkItemProjection } from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MessageId,
  NodeId,
  ObservationDeliveryId,
  ProviderSessionId,
  RequestId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import {
  BOT_LIN,
  TEST_ISO_TS,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerItem,
} from "./workerTestFixtures";

const workId = WorkItemId.make("work-qa-journey");
const id = RuntimeRequestId.make("qa-journey");
const timestamp = DateTime.makeUnsafe(TEST_ISO_TS);
const nodeId = NodeId.make("qa-node");
const pending: OrchestrationV2RuntimeRequest = {
  id,
  nodeId,
  kind: "user_input",
  status: "pending",
  providerTurnId: null,
  nativeRequestRef: null,
  responseCapability: { type: "message" },
  createdAt: timestamp,
  resolvedAt: null,
};
const question: Extract<OrchestrationV2TurnItem, { type: "user_input_request" }> = {
  type: "user_input_request",
  requestId: id,
  id: TurnItemId.make("qa-item"),
  threadId: ThreadId.make(`thread-${workId}`),
  nodeId,
  runId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "waiting",
  title: null,
  startedAt: timestamp,
  completedAt: null,
  updatedAt: timestamp,
  questions: [
    { id: "destination", header: "", question: "Where should I save the report?", options: [] },
    {
      id: "formats",
      header: "",
      question: "Which formats?",
      multiSelect: true,
      allowCustomAnswer: false,
      options: [
        { label: "Markdown", value: "md", description: "" },
        { label: "Text", value: "txt", description: "" },
      ],
    },
    {
      id: "paper",
      header: "",
      question: "Which paper size, if any?",
      required: false,
      allowCustomAnswer: false,
      options: [{ label: "A4", value: "a4", description: "" }],
    },
  ],
};
const domainState = {
  ...makeWorkerBaseDomainState(),
  workItems: { [workId]: makeWorkerItem({ workItemId: workId, status: "running" }) },
  workAttempts: { [`att-${workId}`]: makeWorkerAttempt(workId) },
};
it("lets the Bot handle routine details; submits all required IDs together only after escalation, preserving a failed draft", async () => {
  const dispatchCommand = vi.fn((_command: CommandEnvelope) => true).mockReturnValueOnce(false);
  const view = (request: OrchestrationV2RuntimeRequest) => (
    <div data-exodus-shell="" style={{ height: "85vh", width: "min(100vw,740px)" }}>
      <WorkerLayerSurface
        workItemId={workId}
        domainState={domainState}
        threadDetail={{ runtimeRequests: [request], turnItems: [question] }}
        dispatchCommand={dispatchCommand}
        createRequestId={() => RequestId.make("req-qa-journey")}
      />
    </div>
  );
  await using screen = await render(view(pending), { router: false });
  expect(screen.container.querySelector("form")).toBeNull();
  await expect.element(screen.getByText("Waiting for the dispatching Bot")).toBeVisible();
  await screen.rerender(
    view({ ...pending, escalatedToUserAt: TEST_ISO_TS, escalatedByBotId: BOT_LIN }),
  );
  const submit = screen.getByRole("button", { name: "Send answer" });
  await screen.getByRole("textbox", { name: /Where should I save/ }).fill("In reports");
  await expect.element(submit).toBeDisabled();
  await screen.getByRole("button", { name: "Next question" }).click();
  await screen.getByText("Markdown", { exact: true }).click();
  await screen.getByText("Text", { exact: true }).click();
  await expect.element(submit).toBeEnabled();
  await submit.click();
  await expect.element(screen.getByText("The response could not be confirmed.")).toBeVisible();
  await submit.click();
  expect(dispatchCommand).toHaveBeenCalledTimes(2);
  for (const [command] of dispatchCommand.mock.calls) {
    expect(command.command).toBe("work.answerRuntimeRequest");
    expect(command.payload).toMatchObject({
      runtimeRequestId: id,
      answeredBy: { kind: "user" },
      response: {
        kind: "user_input",
        answers: { destination: "In reports", formats: ["md", "txt"], paper: "" },
      },
    });
  }
  await expect.element(screen.getByRole("button", { name: "Submitted" })).toBeDisabled();
  await screen.rerender(
    view({
      ...pending,
      status: "resolved",
      resolvedAt: timestamp,
      answeredBy: { kind: "user" },
      answers: { destination: "In reports", formats: ["md", "txt"], paper: "" },
    }),
  );
  expect(screen.container.querySelector("form")).toBeNull();
  await expect.element(screen.getByText(/In reports/)).toBeVisible();
});

it("routes Automation and Workflow questions directly to the user; does not present internal calls as permission approvals", async () => {
  const baseItem = domainState.workItems[workId]!;
  const view = (
    initiator: Extract<
      WorkItemProjection["origin"]["initiator"],
      { kind: "automation" | "workflow_step" }
    >,
    request: OrchestrationV2RuntimeRequest,
  ) => (
    <div data-exodus-shell="" style={{ height: "85vh" }}>
      <WorkerLayerSurface
        workItemId={workId}
        domainState={{
          ...domainState,
          workItems: {
            [workId]: {
              ...baseItem,
              origin: {
                conversationId: null,
                bindingId: null,
                messageId: null,
                initiator,
                audience: baseItem.origin.audience,
              },
            } as WorkItemProjection,
          },
        }}
        threadDetail={{ runtimeRequests: [request], turnItems: [question] }}
        dispatchCommand={() => true}
      />
    </div>
  );
  const automation = {
    kind: "automation",
    deliveryId: ObservationDeliveryId.make("observed-qa"),
  } as const;
  const workflow = { kind: "workflow_step", runId: "wf-run", stepName: "research" } as const;
  await using screen = await render(view(automation, pending), { router: false });
  const send = screen.getByRole("button", { name: "Send answer" });
  await expect.element(send).toBeVisible();
  await screen.rerender(view(workflow, pending));
  await expect.element(send).toBeVisible();
  for (const kind of ["auth_refresh", "dynamic_tool_call"] as const) {
    await screen.rerender(view(workflow, { ...pending, kind }));
    expect(screen.container.querySelector("[data-slot='worker-approval-card']")).toBeNull();
    expect(screen.container.querySelector("[data-status='waiting_approval']")).toBeNull();
  }
  await screen.rerender(view(workflow, { ...pending, kind: "permission" }));
  expect(screen.container.querySelector("[data-approval]")).toBeNull();
  await screen.rerender(
    view(workflow, {
      ...pending,
      kind: "permission",
      responseCapability: { type: "live", providerSessionId: ProviderSessionId.make("session") },
    }),
  );
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await screen.rerender(view(workflow, { ...pending, status: "expired" }));
  await expect.element(screen.getByText("Request expired")).toBeVisible();
  expect(screen.container.querySelector("form")).toBeNull();
});

it("reopens the original Bot answer plus its ordered human overrides, scoped to this question and thread", async () => {
  const resolved: OrchestrationV2RuntimeRequest = {
    ...pending,
    status: "resolved",
    answeredBy: { kind: "bot", botId: BOT_LIN },
    answers: { destination: "Library", formats: ["txt"], paper: "" },
    resolvedAt: timestamp,
  };
  const entry = (key: string, destination: string) =>
    ({
      id: MessageId.make(key),
      threadId: question.threadId,
      role: "user",
      createdBy: "user",
      creationSource: "server",
      workerQuestionOverride: { requestId: id, answers: { destination } },
    }) as const;
  const history = [
    entry("first", "Archive"),
    {
      ...entry("wrong-question", "No A"),
      workerQuestionOverride: {
        requestId: RuntimeRequestId.make("other-question"),
        answers: { destination: "No A" },
      },
    },
    { ...entry("wrong-thread", "No B"), threadId: ThreadId.make("other-thread") },
    { ...entry("not-human", "No C"), createdBy: "agent" },
    {
      id: MessageId.make("legacy"),
      threadId: question.threadId,
      role: "user",
      createdBy: "user",
      creationSource: "server",
    },
    entry("latest", "Library"),
  ] as const;
  const dispatchCommand = vi.fn((_command: CommandEnvelope) => true);
  const overview = (withHistory: boolean) => (
    <div data-exodus-shell="" style={{ height: "85vh", width: "min(420px, 100%)" }}>
      <WorkerLayerSurface
        workItemId={workId}
        domainState={domainState}
        threadDetail={{
          runtimeRequests: [resolved],
          turnItems: [question],
          messages: withHistory ? history : [],
        }}
        dispatchCommand={dispatchCommand}
        createRequestId={() => RequestId.make("override-qa")}
      />
    </div>
  );
  {
    await using screen = await render(overview(false), { router: false });
    await screen.getByRole("button", { name: "Add your override" }).click();
    await screen.getByRole("textbox", { name: /Where should I save/ }).fill("Archive");
    await screen.getByRole("button", { name: "Next question" }).click();
    await screen.getByText("Markdown", { exact: true }).click();
    await screen.getByRole("button", { name: "Send answer" }).click();
    expect(dispatchCommand.mock.calls[0]?.[0].payload).toMatchObject({
      runtimeRequestId: id,
      response: { answers: { destination: "Archive", formats: ["md"], paper: "" } },
    });
    await expect.element(screen.getByRole("button", { name: "Submitted" })).toBeDisabled();
  }
  await using fresh = await render(overview(true), { router: false });
  const prose = fresh.container.querySelector("[data-slot='worker-qa-prose']");
  expect(prose?.textContent).toContain("Library");
  expect(prose?.textContent).toContain("Text");
  expect(
    [...fresh.container.querySelectorAll("[data-slot='worker-user-note-body']")].map((el) => {
      expect(getComputedStyle(el).whiteSpace).toBe("pre-wrap");
      expect(el.getBoundingClientRect().width).toBeLessThanOrEqual(420);
      expect(el.scrollWidth).toBeLessThanOrEqual(el.clientWidth + 1);
      return (el as HTMLElement).innerText.split("\n");
    }),
  ).toEqual([
    ["Where should I save the report?", "Archive"],
    ["Where should I save the report?", "Library"],
  ]);
  expect(fresh.container.textContent).not.toMatch(/No [A-D]/);
});
