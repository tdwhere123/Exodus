import { RunId, RequestId, WorkItemId } from "@exodus/contracts/protocol/identity";
import type { WorkAttemptProjection, WorkItemProjection } from "@exodus/contracts/work";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import { makeWorkerAttempt, makeWorkerBaseDomainState, makeWorkerItem } from "./workerTestFixtures";

it("shows one neutral unconfirmed notice, then replaces it with confirmed status", async () => {
  const workItemId = WorkItemId.make("work-status-transition");
  const dispatchCommand = vi.fn(() => true);
  const base = makeWorkerBaseDomainState();
  const view = (item: Partial<WorkItemProjection>, attempt: Partial<WorkAttemptProjection>) => (
    <div data-exodus-shell="">
      <span data-testid="worker-error-probe" style={{ color: "var(--ex-error)" }} />
      <WorkerLayerSurface
        workItemId={workItemId}
        domainState={{
          ...base,
          workItems: { [workItemId]: makeWorkerItem({ workItemId, ...item }) },
          workAttempts: { [`att-${workItemId}`]: makeWorkerAttempt(workItemId, attempt) },
        }}
        dispatchCommand={dispatchCommand}
        createRequestId={() => RequestId.make("req-worker-status")}
        onBack={() => {}}
      />
    </div>
  );
  await using screen = await render(
    view({ status: "waiting", waitingReason: "unknown_outcome" }, { phase: "dispatch_unknown" }),
    { router: false },
  );
  const notice = screen.getByText(/Reconciling Worker status before allowing retry/);
  const status = "[data-slot='worker-status']";
  await expect.element(notice).toBeVisible();
  const noticePanel = screen.container.querySelector(
    "[data-slot='worker-unknown-outcome-notice']",
  )!;
  expect(noticePanel.getAttribute("data-variant")).toBe("subtle");
  expect(getComputedStyle(noticePanel).color).not.toBe(
    getComputedStyle(screen.getByTestId("worker-error-probe").element()).color,
  );
  expect(
    screen.container.querySelectorAll("[data-slot='worker-unknown-outcome-notice']"),
  ).toHaveLength(1);
  expect(screen.container.querySelector(status)).toBeNull();
  await expect
    .element(screen.getByRole("button", { name: "Retry", exact: true }))
    .not.toBeInTheDocument();

  await screen.rerender(view({ status: "running" }, { phase: "accepted" }));
  await expect.element(notice).not.toBeInTheDocument();
  expect(screen.container.querySelector(status)?.getAttribute("data-status")).toBe("queued");

  await screen.rerender(
    view(
      { status: "running" },
      { phase: "result_pending", runId: RunId.make("confirmed-worker-run") },
    ),
  );
  expect(screen.container.querySelector(status)?.getAttribute("data-status")).toBe("running");

  await screen.rerender(
    view(
      { status: "waiting", waitingReason: "failed" },
      {
        phase: "result_committed",
        terminalOutcome: "failed",
        failureReason: "Confirmed fixture failure",
      },
    ),
  );
  await expect.element(notice).not.toBeInTheDocument();
  const badge = screen.container.querySelector(status)!;
  expect(badge.getAttribute("data-status")).toBe("failed");
  expect(getComputedStyle(badge).color).toBe(
    getComputedStyle(screen.getByTestId("worker-error-probe").element()).color,
  );
  await expect.element(screen.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
});
