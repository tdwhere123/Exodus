import type { UsageProviderKind } from "@t3tools/contracts";

export function providerColors(_scheme: "light" | "dark"): Record<UsageProviderKind, string> {
  return {
    pi: "#4d9f8a",
  };
}
