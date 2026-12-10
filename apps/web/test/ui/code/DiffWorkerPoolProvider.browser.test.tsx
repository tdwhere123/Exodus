import { useWorkerPool } from "@pierre/diffs/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { DIFF_THEME_NAMES } from "~/ui/code/diffRendering";
import { fakeTimers, render } from "../../render";

const poolMocks = vi.hoisted(() => {
  interface RecordedPool {
    readonly poolOptions: { readonly poolSize?: number; readonly totalASTLRUCacheSize?: number };
    readonly renderOptions: { readonly theme?: unknown };
    readonly terminate: ReturnType<typeof vi.fn>;
    initialized: boolean;
  }
  const instances: RecordedPool[] = [];

  class MockWorkerPoolManager {
    readonly poolOptions: RecordedPool["poolOptions"];
    readonly renderOptions: RecordedPool["renderOptions"];
    readonly terminate = vi.fn(() => {
      this.initialized = false;
    });
    initialized = false;

    constructor(
      poolOptions: RecordedPool["poolOptions"],
      renderOptions: RecordedPool["renderOptions"],
    ) {
      this.poolOptions = poolOptions;
      this.renderOptions = renderOptions;
      instances.push(this);
    }

    isInitialized() {
      return this.initialized;
    }

    isWorkingPool() {
      return true;
    }

    initialize() {
      this.initialized = true;
      return Promise.resolve();
    }
  }

  return { instances, MockWorkerPoolManager };
});

vi.mock("@pierre/diffs/worker", () => ({
  WorkerPoolManager: poolMocks.MockWorkerPoolManager,
}));

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({
  default: class MockDiffsWorker {
    terminate() {}
  },
}));

import { DiffWorkerPoolProvider } from "~/ui/code/DiffWorkerPoolProvider";

function PoolConsumer({ onPool }: { readonly onPool: (pool: unknown) => void }) {
  const pool = useWorkerPool();
  onPool(pool);
  return <span data-testid="ready-child">ready</span>;
}

describe("DiffWorkerPoolProvider", () => {
  it("shares a single global pool capped at two workers with idle eviction across appearances", async () => {
    using _timers = fakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hardwareConcurrency = Object.getOwnPropertyDescriptor(navigator, "hardwareConcurrency");
    Object.defineProperty(navigator, "hardwareConcurrency", {
      value: 16,
      configurable: true,
    });

    try {
      const seenPools: unknown[] = [];

      await using firstScreen = await render(
        <DiffWorkerPoolProvider appearance="light">
          <PoolConsumer onPool={(pool) => seenPools.push(pool)} />
        </DiffWorkerPoolProvider>,
      );

      expect(poolMocks.instances).toHaveLength(1);
      expect(poolMocks.instances[0]!.poolOptions.poolSize).toBe(2);
      expect(poolMocks.instances[0]!.renderOptions.theme).toEqual(DIFF_THEME_NAMES);
      expect(seenPools.at(-1)).toBe(poolMocks.instances[0]);

      // Mounting a dark consumer reuses the exact same global pool instead of allocating a second pool.
      await using secondScreen = await render(
        <DiffWorkerPoolProvider appearance="dark">
          <PoolConsumer onPool={(pool) => seenPools.push(pool)} />
        </DiffWorkerPoolProvider>,
      );

      expect(poolMocks.instances).toHaveLength(1);
      expect(seenPools.at(-1)).toBe(poolMocks.instances[0]);

      // Disposing only one consumer keeps the pool alive past the idle TTL.
      await firstScreen[Symbol.asyncDispose]();
      await vi.advanceTimersByTimeAsync(35_000);
      expect(poolMocks.instances[0]!.terminate).not.toHaveBeenCalled();

      // Disposing the final consumer starts the 30s idle eviction timer.
      await secondScreen[Symbol.asyncDispose]();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(poolMocks.instances[0]!.terminate).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(poolMocks.instances[0]!.terminate).toHaveBeenCalledTimes(1);

      // Re-mounting after eviction creates a new pool sized for low-core machines (floor 1, max 2).
      Object.defineProperty(navigator, "hardwareConcurrency", {
        value: 1,
        configurable: true,
      });
      await using thirdScreen = await render(
        <DiffWorkerPoolProvider appearance="light">
          <PoolConsumer onPool={(pool) => seenPools.push(pool)} />
        </DiffWorkerPoolProvider>,
      );

      expect(poolMocks.instances).toHaveLength(2);
      expect(poolMocks.instances[1]!.poolOptions.poolSize).toBe(1);
      expect(seenPools.at(-1)).toBe(poolMocks.instances[1]);

      await thirdScreen[Symbol.asyncDispose]();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(poolMocks.instances[1]!.terminate).toHaveBeenCalledTimes(1);
    } finally {
      if (hardwareConcurrency) {
        Object.defineProperty(navigator, "hardwareConcurrency", hardwareConcurrency);
      } else {
        Reflect.deleteProperty(navigator, "hardwareConcurrency");
      }
    }
  });
});
