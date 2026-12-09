import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import { describe, expect, it } from "vite-plus/test";

import { chooseLoadBalancedEnvironment } from "../../../src/execution/provider/load-balancing.ts";

const now = 100_000;

function makeSnapshot(overrides: Partial<HostResourcesSnapshot> = {}): HostResourcesSnapshot {
  return {
    epoch: "epoch-1",
    revision: 1,
    sampledAt: now,
    freshness: { status: "fresh", maxStalenessMs: 6_000 },
    measurementScope: {
      containment: "cgroup_and_host",
      cgroupPath: "/sys/fs/cgroup/exodus.slice",
      memoryDomain: "cgroup_clamped_host",
    },
    provenance: {
      cpuUtilization: "cgroup_v2",
      cpuCount: "cgroup_v2",
      availableMemoryBytes: "cgroup_v2",
      totalMemoryBytes: "cgroup_v2",
      cgroupHeadroom: "cgroup_v2",
    },
    cpuUtilization: 0.2,
    cpuCount: 8,
    availableMemoryBytes: 8_000,
    totalMemoryBytes: 16_000,
    limitingHeadroomBytes: 8_000,
    swapFreeBytes: null,
    cpuQuotaPercent: null,
    ...overrides,
  };
}

describe("chooseLoadBalancedEnvironment", () => {
  it("rejects stale or unknown snapshot freshness regardless of sampledAt", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "stale-flag",
            resources: makeSnapshot({ freshness: { status: "stale", maxStalenessMs: 6_000 } }),
            weight: 2,
          },
          {
            environmentId: "unknown-flag",
            resources: makeSnapshot({ freshness: { status: "unknown", maxStalenessMs: 6_000 } }),
            weight: 2,
          },
        ],
        now,
      ),
    ).toBeNull();
  });

  it("enforces host maxStalenessMs when receivedAt is absent and prefers headroom/quota capacity", () => {
    expect(
      chooseLoadBalancedEnvironment(
        [
          {
            environmentId: "expired-host-sample",
            resources: makeSnapshot({ sampledAt: now - 6_500 }),
            weight: 5,
          },
          {
            environmentId: "tight-cgroup-headroom",
            resources: makeSnapshot({ limitingHeadroomBytes: 400 }),
            weight: 5,
          },
          {
            environmentId: "throttled-quota",
            resources: makeSnapshot({ cpuQuotaPercent: 50 }),
            weight: 1,
          },
          {
            environmentId: "healthy-headroom",
            resources: makeSnapshot({
              cpuCount: 4,
              cpuQuotaPercent: 400,
              limitingHeadroomBytes: 8_000,
            }),
            weight: 1,
          },
        ],
        now,
      ),
    ).toBe("healthy-headroom");
  });

  it("uses receivedAt window when host and client clocks skew", () => {
    const candidate = {
      environmentId: "skewed",
      resources: makeSnapshot({ sampledAt: now + 60_000 }),
      receivedAt: now,
      weight: 1,
    };
    expect(chooseLoadBalancedEnvironment([candidate], now)).toBe("skewed");
    expect(chooseLoadBalancedEnvironment([candidate], now + 15_001)).toBeNull();
  });
});
