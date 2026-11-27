import type { UsageProviderKind } from "@exodus/contracts/execution";

export function providerColors(_scheme: "light" | "dark"): Record<UsageProviderKind, string> {
  return {
    pi: "#4d9f8a",
  };
}
