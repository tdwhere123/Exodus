import type { HostResourcesSnapshot } from "@exodus/contracts/host";

export type LoadBalancedHostResources = Pick<
  HostResourcesSnapshot,
  "sampledAt" | "cpuUtilization" | "cpuCount" | "availableMemoryBytes" | "totalMemoryBytes"
> &
  Partial<
    Pick<
      HostResourcesSnapshot,
      | "epoch"
      | "revision"
      | "freshness"
      | "measurementScope"
      | "provenance"
      | "limitingHeadroomBytes"
      | "swapFreeBytes"
      | "cpuQuotaPercent"
    >
  >;

const CLIENT_FRESHNESS_WINDOW_MS = 15_000;

/** Callers supply only connected machines hosting the project and selected provider. */
export function chooseLoadBalancedEnvironment(
  candidates: ReadonlyArray<{
    environmentId: string;
    resources: LoadBalancedHostResources | null;
    /** Client receipt time avoids comparing clocks on different machines. */
    receivedAt?: number;
    weight: number;
  }>,
  now: number,
): string | null {
  let selected: string | null = null;
  let bestScore = 0;
  for (const { environmentId, resources, receivedAt, weight } of candidates) {
    if (!resources || !Number.isFinite(weight) || weight <= 0) {
      continue;
    }
    if (resources.freshness !== undefined && resources.freshness.status !== "fresh") {
      continue;
    }
    const sampledAt = receivedAt ?? resources.sampledAt;
    const maxAgeMs =
      receivedAt !== undefined
        ? CLIENT_FRESHNESS_WINDOW_MS
        : Math.min(
            CLIENT_FRESHNESS_WINDOW_MS,
            resources.freshness?.maxStalenessMs ?? CLIENT_FRESHNESS_WINDOW_MS,
          );
    if (
      now - sampledAt > maxAgeMs ||
      sampledAt > now + 5_000 ||
      resources.cpuUtilization === null ||
      resources.cpuUtilization >= 0.95 ||
      resources.totalMemoryBytes <= 0 ||
      resources.cpuCount <= 0
    ) {
      continue;
    }
    const effectiveCpuCount =
      resources.cpuQuotaPercent !== undefined && resources.cpuQuotaPercent !== null
        ? resources.cpuQuotaPercent <= 0
          ? 0
          : Math.min(resources.cpuCount, resources.cpuQuotaPercent / 100)
        : resources.cpuCount;
    if (effectiveCpuCount <= 0) {
      continue;
    }
    const effectiveAvailableBytes =
      resources.limitingHeadroomBytes !== undefined && resources.limitingHeadroomBytes !== null
        ? Math.min(resources.availableMemoryBytes, resources.limitingHeadroomBytes)
        : resources.availableMemoryBytes;
    const memoryAvailable = effectiveAvailableBytes / resources.totalMemoryBytes;
    if (memoryAvailable <= 0.05) continue;
    const score = weight * effectiveCpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
    if (score > bestScore) {
      selected = environmentId;
      bestScore = score;
    }
  }
  return selected;
}
