import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, WorkItemId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import { WorkerLayerSurface } from "~/domains/work/worker/connected/ConnectedWorkerLayerView";
import { render } from "../../../../render";
import {
  makeWorkerBaseDomainState,
  makeWorkerDelivery,
  makeWorkerItem,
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
