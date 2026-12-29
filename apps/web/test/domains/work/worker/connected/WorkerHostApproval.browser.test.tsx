import {
  ApproveProjectGrantRequestCommand,
  type ProjectGrantRequest,
} from "@exodus/contracts/access";
import {
  EntityVersion,
  EnvironmentId,
  ProjectGrantRequestId,
  ProjectId,
  RequestId,
  RunId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { WorkDecideHostGrantCommand } from "@exodus/contracts/work";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { BackgroundWorkWorkspace } from "~/domains/work/background/BackgroundWorkResourceView";
import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { InboxPendingReviewCard } from "~/domains/work/inbox/cards/InboxPendingReviewCard";
import { AttentionWorkspace } from "~/domains/work/attention/AttentionResourceView";
import { projectAttention } from "~/domains/work/attention/attentionController";
import { render } from "../../../../render";
import { emptyObservation, grantRequest } from "../../attention/attentionFixtures";
import {
  BOT_ADA,
  CONV_MAIN,
  TEST_ISO_TS,
  makeWorkerAttempt,
  makeWorkerBaseDomainState,
  makeWorkerItem,
} from "./workerTestFixtures";

const workItemId = WorkItemId.make("worker-before-attempt");
const environmentId = EnvironmentId.make("remote-build-host");
const projectId = ProjectId.make("remote-docs");
const request = {
  requestId: "original-host-request",
  botId: BOT_ADA,
  environmentId,
  projectId,
  workItemId,
  createdAt: TEST_ISO_TS,
  updatedAt: TEST_ISO_TS,
};

function domain(status: "pending" | "approved" | "rejected") {
  const item = makeWorkerItem({
    workItemId,
    projectId: null,
    targetEnvironmentId: environmentId,
    remoteProjectId: projectId,
    hostGrantRequest: { ...request, status },
    ...(status === "pending"
      ? ({
          status: "waiting",
          waitingReason: "host_grant_approval",
          currentAttemptId: null,
        } as const)
      : status === "rejected"
        ? ({
            status: "rejected",
            rejectionReason: "host_grant_rejected",
            currentAttemptId: null,
          } as const)
        : ({ status: "running" } as const)),
  });
  return { ...makeWorkerBaseDomainState(), workItems: { [workItemId]: item } };
}

it("approves the original host request from Inbox without settling the project request", async () => {
  const dispatch = vi.fn(async () => true);
  const project = (status: "pending" | "approved", canDecideHostGrants = true) =>
    projectAttention({
      domainState: {
        ...domain(status),
        projectGrantRequests: { [grantRequest.requestId]: grantRequest },
      },
      observationState: emptyObservation,
      canDecideHostGrants,
    });
  const rows = project("pending").card.pendingItems;
  expect(rows.map((row) => row.kind).sort()).toEqual(["host-access", "project-access"]);
  expect(project("pending", false).card.pendingItems.map((row) => row.kind)).toEqual([
    "project-access",
  ]);
  const row = rows.find((row) => row.kind === "host-access")!;
  await using screen = await render(<InboxPendingReviewCard row={row} dispatch={dispatch} />);
  await screen.getByRole("button", { name: "View approval" }).click();
  const approval = page.getByRole("dialog", { name: row.summary });
  await expect
    .poll(() => approval.element().textContent)
    .toContain(
      "Read and dispatch Workers on remote-build-host for project remote-docs until revoked.",
    );
  expect(dispatch).not.toHaveBeenCalled();
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    channel: "exodus",
    envelope: expect.objectContaining({
      command: WorkDecideHostGrantCommand,
      payload: { requestId: request.requestId, decision: "approve" },
    }),
  });
  await expect
    .element(approval.getByRole("status"))
    .toHaveTextContent("Confirmed. Waiting for the update…");
  expect(project("approved").card.pendingItems.map((item) => item.kind)).toEqual([
    "project-access",
  ]);
});

it("denies the host request from Attention and removes the waiting row on projection", async () => {
  const dispatch = vi.fn(async () => true);
  const view = (status: "pending" | "rejected") => (
    <AttentionWorkspace
      dispatch={dispatch}
      pendingItems={
        projectAttention({ domainState: domain(status), observationState: emptyObservation }).card
          .pendingItems
      }
    />
  );
  await using screen = await render(view("pending"));
  await screen.getByRole("button", { name: "Deny" }).click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith({
    channel: "exodus",
    envelope: expect.objectContaining({
      command: WorkDecideHostGrantCommand,
      payload: { requestId: request.requestId, decision: "reject" },
    }),
  });
  await screen.rerender(view("rejected"));
  await expect.element(screen.getByText("Nothing waiting for you")).toBeVisible();
});

it.each([
  ["Approve", "approve", "approved", "Approved"],
  ["Deny", "reject", "rejected", "Denied"],
] as const)(
  "handles %s in Worker details before any attempt exists",
  async (label, decision, status, result) => {
    const dispatch = vi.fn((_envelope: CommandEnvelope) => true).mockReturnValueOnce(false);
    const view = (value: Parameters<typeof domain>[0]) => (
      <div data-exodus-shell="" style={{ height: "85vh", width: "min(100vw,740px)" }}>
        <WorkerLayerSurface
          canDecideHostGrants
          domainState={domain(value)}
          workItemId={workItemId}
          dispatchCommand={dispatch}
          createRequestId={() => RequestId.make("worker-decision")}
        />
      </div>
    );
    await using screen = await render(view("pending"), { router: false });
    await expect.element(screen.getByText("Remote host access")).toBeVisible();
    const button = screen.getByRole("button", { name: label, exact: true });
    await button.click();
    await expect.element(screen.getByText("Could not confirm the Worker action.")).toBeVisible();
    await button.click();
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        command: WorkDecideHostGrantCommand,
        requestId: "worker-decision",
        payload: { requestId: request.requestId, decision },
      }),
    );
    await screen.rerender(view(status));
    await expect.element(screen.getByText(result, { exact: true })).toBeVisible();
    await expect.element(button).not.toBeInTheDocument();
  },
);

it("preserves the original Worker decision through Background Work until a matching receipt", async () => {
  const workId = WorkItemId.make("worker-project-consent");
  const item = makeWorkerItem({ workItemId: workId });
  const runId = RunId.make("worker-project-consent-run");
  const attempt = makeWorkerAttempt(workId, { runId });
  const consent: ProjectGrantRequest = {
    requestId: ProjectGrantRequestId.make("worker-only-consent"),
    targetKind: "project_access",
    botId: BOT_ADA,
    projectId: item.projectId,
    operation: "write",
    operationOrigin: { bindingId: attempt.bindingId, runId },
    requestedAccess: "work",
    conversationId: CONV_MAIN,
    workItemId: null,
    status: "pending",
    reason: "Update the local project note",
    decidedAt: null,
    version: EntityVersion.make(2),
    createdAt: TEST_ISO_TS,
    updatedAt: TEST_ISO_TS,
  };
  let receipts = 0;
  const dispatch = vi.fn(async (envelope: CommandEnvelope) => ({
    receiptId: "worker-project-receipt",
    requestId: ++receipts === 1 ? RequestId.make("unrelated-command") : envelope.requestId,
    command: envelope.command,
    outcome: { kind: "success" },
  }));
  let calls = 0;
  await using screen = await render(
    <div data-exodus-shell="" style={{ height: "85vh", width: "min(100vw,740px)" }}>
      <BackgroundWorkWorkspace
        canDecideHostGrants
        domainState={{
          ...makeWorkerBaseDomainState(),
          workItems: { [workId]: item },
          workAttempts: { [attempt.attemptId]: attempt },
          projectGrantRequests: { [consent.requestId]: consent },
        }}
        initialFilter={{ workItemId: workId }}
        dispatchCommand={async () => true}
        dispatchProjectDecision={dispatch}
        createRequestId={() => RequestId.make(`worker-consent-attempt-${++calls}`)}
      />
    </div>,
    { router: false },
  );
  const once = screen.getByRole("button", { name: "Allow once", exact: true });
  await expect.element(screen.getByText("Update the local project note")).toBeVisible();
  await expect.element(screen.getByText("Allow edits and commands")).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  await once.click();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      command: ApproveProjectGrantRequestCommand,
      payload: {
        requestId: consent.requestId,
        expectedVersion: consent.version,
        access: "work",
        once: true,
      },
    }),
  );
  await expect.element(screen.getByText("Decision not yet confirmed.")).toBeVisible();
  await expect.element(once).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Deny" })).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Allow for project", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Check and retry original request" }).click();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]?.[0]).toEqual(dispatch.mock.calls[0]?.[0]);
  await expect.element(screen.getByText("Saved", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Check and retry original request" }))
    .not.toBeInTheDocument();
});
