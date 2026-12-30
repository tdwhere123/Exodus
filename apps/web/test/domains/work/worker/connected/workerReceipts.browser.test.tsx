import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { EntityVersion, RequestId, WorkItemId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import {
  makeWorkerBaseDomainState,
  makeWorkerDelivery,
  makeWorkerItem,
  TEST_ISO_TS,
} from "./workerTestFixtures";

it("only marks the displayed result viewed, retries after reconnect, and does not mark it again", async () => {
  const workItemId = WorkItemId.make("work-visible-receipt");
  const delivery = makeWorkerDelivery(workItemId);
  const state = {
    ...makeWorkerBaseDomainState(),
    workItems: { [workItemId]: makeWorkerItem({ workItemId, status: "completed" }) },
    workDeliveries: { [delivery.deliveryId]: delivery },
  };
  const dispatch = vi.fn((_command: CommandEnvelope) => true).mockReturnValueOnce(false);
  const createRequestId = () => RequestId.make("req-worker-receipt");
  const view = (status: "ready" | "loading" | "error") => (
    <WorkerLayerSurface
      workItemId={workItemId}
      domainState={state}
      status={status}
      dispatchCommand={dispatch}
      createRequestId={createRequestId}
    />
  );
  await using screen = await render(view("loading"), { router: false });
  await screen.rerender(view("error"));
  expect(dispatch).not.toHaveBeenCalled();
  await screen.rerender(view("ready"));
  expect(dispatch).toHaveBeenCalledTimes(1);
  await screen.rerender(view("loading"));
  await screen.rerender(view("ready"));
  expect(dispatch).toHaveBeenCalledTimes(2);
  await screen.rerender(view("loading"));
  await screen.rerender(view("ready"));
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls.map(([command]) => command.command)).toEqual([
    "work.markUserViewed",
    "work.markUserViewed",
  ]);
});

it("skips hidden results and a viewed delivery after reopening, then marks the newly opened result", async () => {
  const first = WorkItemId.make("work-first");
  const second = WorkItemId.make("work-second");
  const original = makeWorkerDelivery(first);
  const next = makeWorkerDelivery(second);
  const initial = {
    ...makeWorkerBaseDomainState(),
    workItems: {
      [first]: makeWorkerItem({ workItemId: first, title: "First task", status: "completed" }),
      [second]: makeWorkerItem({ workItemId: second, title: "Second task" }),
    },
    workDeliveries: { [original.deliveryId]: original },
  };
  const dispatch = vi.fn((_command: CommandEnvelope) => true);
  const view = (workItemId: WorkItemId, state: DomainProjectionState) => (
    <WorkerLayerSurface workItemId={workItemId} domainState={state} dispatchCommand={dispatch} />
  );

  // A UI delivery update changes the receipt version while the user is looking elsewhere.
  const delivered = { ...original, uiDeliveredAt: TEST_ISO_TS, version: EntityVersion.make(2) };
  {
    // The Worker surface takes its selection directly from props, independent of routing.
    await using screen = await render(view(first, initial), { router: false });
    await expect.element(screen.getByRole("heading", { name: "First task" })).toBeVisible();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      command: "work.markUserViewed",
      payload: { deliveryId: original.deliveryId, expectedVersion: original.version },
    });
    await screen.rerender(view(second, initial));
    const updated = { ...initial, workDeliveries: { [delivered.deliveryId]: delivered } };
    await screen.rerender(view(second, updated));
    await expect.element(screen.getByRole("heading", { name: "Second task" })).toBeVisible();
    expect(dispatch).toHaveBeenCalledTimes(1);
  }

  const restored = {
    ...initial,
    workItems: {
      ...initial.workItems,
      [second]: makeWorkerItem({ workItemId: second, title: "Second task", status: "completed" }),
    },
    workDeliveries: {
      [delivered.deliveryId]: {
        ...delivered,
        userViewedAt: TEST_ISO_TS,
        version: EntityVersion.make(3),
      },
      [next.deliveryId]: next,
    },
  };
  // Reopen with a fresh component and the server projection, without a router.
  await using reopened = await render(view(first, restored), { router: false });
  await expect.element(reopened.getByRole("heading", { name: "First task" })).toBeVisible();
  expect(dispatch).toHaveBeenCalledTimes(1);
  await reopened.rerender(view(second, restored));
  await expect.element(reopened.getByRole("heading", { name: "Second task" })).toBeVisible();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(dispatch.mock.calls[1]?.[0]).toMatchObject({
    command: "work.markUserViewed",
    payload: { deliveryId: next.deliveryId, expectedVersion: next.version },
  });
});
