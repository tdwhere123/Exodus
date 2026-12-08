import { describe, expect, it, vi } from "vite-plus/test";

import { withUiCleanup } from "~/ui/withUiCleanup";

describe("withUiCleanup", () => {
  it("starts immediately and only runs the cleanup after the operation settles", async () => {
    const events: string[] = [];
    const result = Promise.withResolvers<number>();
    const run = withUiCleanup(
      () => {
        events.push("started");
        return result.promise;
      },
      () => {
        events.push("finished");
      },
    );
    expect(events).toEqual(["started"]);
    result.resolve(7);
    await expect(run).resolves.toBe(7);
    expect(events).toEqual(["started", "finished"]);
  });

  it("releases on a synchronous throw or asynchronous rejection without hiding the cause", async () => {
    const error = new Error("rejected");
    for (const operation of [
      () => {
        throw error;
      },
      () => Promise.reject(error),
    ]) {
      const cleanup = vi.fn();
      await expect(withUiCleanup(operation, cleanup)).rejects.toBe(error);
      expect(cleanup).toHaveBeenCalledTimes(1);
    }
  });
});
