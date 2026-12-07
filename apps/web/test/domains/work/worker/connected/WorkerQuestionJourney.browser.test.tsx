import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from "@exodus/contracts/execution";
import type { WorkItemProjection } from "@exodus/contracts/work";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  NodeId,
  ObservationDeliveryId,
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
  await expect.element(screen.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
  await screen.rerender(view(workflow, { ...pending, status: "expired" }));
  await expect.element(screen.getByText("Request expired")).toBeVisible();
  expect(screen.container.querySelector("form")).toBeNull();
});
