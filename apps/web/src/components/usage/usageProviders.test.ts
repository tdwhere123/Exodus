import { describe, expect, it } from "vite-plus/test";

import { rankProvidersByMetric } from "./usageProviders";

describe("rankProvidersByMetric", () => {
  it("returns the only usage provider for both metrics", () => {
    const totals = [{ provider: "pi" as const, totalTokens: 100, costUsd: 20 }];
    const providers = ["pi"] as const;

    expect(rankProvidersByMetric(providers, totals, "tokens")).toEqual(["pi"]);
    expect(rankProvidersByMetric(providers, totals, "cost")).toEqual(["pi"]);
  });

  it("keeps the shared provider list unchanged", () => {
    const totals = [{ provider: "pi" as const, totalTokens: 10, costUsd: 1 }];
    const providers = ["pi"] as const;

    expect(rankProvidersByMetric(providers, totals, "tokens")).toEqual(["pi"]);
    expect(providers).toEqual(["pi"]);
  });
});
