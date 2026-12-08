import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { RequestId, WorkItemId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";

import {
  acknowledgeWorkerUiDeliveredReceipts,
  acknowledgeWorkerUserViewedReceipt,
} from "~/domains/work/worker/connected/workerCommands";
import { makeWorkerDelivery } from "./workerTestFixtures";

it.each(["delivered", "viewed"] as const)(
  "does not lose a %s receipt across unconfirmed dispatches or send twice concurrently",
  async (kind) => {
    const delivery = makeWorkerDelivery(WorkItemId.make("work-receipt"));
    const acknowledgedKeys = new Set<string>();
    const createRequestId = vi.fn(() => RequestId.make("req-worker-receipt"));
    const pending = Promise.withResolvers<boolean>();
    const dispatchCommand = vi
      .fn((_envelope: CommandEnvelope): boolean | Promise<boolean> => true)
      .mockReturnValueOnce(pending.promise)
      .mockReturnValueOnce(false)
      .mockImplementationOnce(() => {
        throw new Error("not connected");
      });

    const attempt = () => {
      const input = { acknowledgedKeys, createRequestId, dispatchCommand };
      return kind === "viewed"
        ? acknowledgeWorkerUserViewedReceipt({ ...input, delivery })
        : acknowledgeWorkerUiDeliveredReceipts({ ...input, deliveries: [delivery, delivery] }) ===
            1;
    };

    expect(attempt()).toBe(true);
    expect(attempt()).toBe(false);
    expect(dispatchCommand).toHaveBeenCalledTimes(1);
    pending.reject(new Error("connection lost"));
    await vi.waitFor(() => expect(acknowledgedKeys.size).toBe(0));
    expect(dispatchCommand).toHaveBeenCalledTimes(1);

    expect(attempt()).toBe(true);
    await vi.waitFor(() => expect(acknowledgedKeys.size).toBe(0));
    expect(dispatchCommand).toHaveBeenCalledTimes(2);
    expect(attempt()).toBe(true);
    await vi.waitFor(() => expect(acknowledgedKeys.size).toBe(0));
    expect(attempt()).toBe(true);
    await Promise.resolve();
    expect(attempt()).toBe(false);
    expect(dispatchCommand).toHaveBeenCalledTimes(4);
    expect(createRequestId).toHaveBeenCalledTimes(4);
    expect(dispatchCommand.mock.calls.map(([envelope]) => envelope.command)).toEqual(
      Array(4).fill(kind === "viewed" ? "work.markUserViewed" : "work.markUiDelivered"),
    );
  },
);
