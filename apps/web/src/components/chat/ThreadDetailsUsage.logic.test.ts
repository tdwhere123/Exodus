import { ProviderDriverKind, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { ServerProvider } from "@exodus/contracts/host";
import type { ServerProviderUsageLimits } from "@exodus/contracts/execution";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadDetailsLimits } from "./ThreadDetailsUsage.logic";

const now = Date.parse("2026-10-30T12:00:00.000Z");
const checkedAt = "2026-10-30T11:59:00.000Z";
const claude = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");

function limitsAt(usedPercent: number): ServerProviderUsageLimits {
  return {
    checkedAt,
    windows: [
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent,
        windowDurationMins: 300,
        resetsAt: "2026-10-30T13:17:00.000Z",
      },
    ],
  };
}

function claudeInstance(usageLimits?: ServerProviderUsageLimits): ServerProvider {
  return {
    instanceId,
    driver: claude,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: {
      status: "authenticated",
    },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    ...(usageLimits === undefined ? {} : { usageLimits }),
  };
}

describe("resolveThreadDetailsLimits", () => {
  it("shows the selected instance's native usage limits", () => {
    expect(resolveThreadDetailsLimits(instanceId, [claudeInstance(limitsAt(20))], now)).toEqual({
      kind: "instance",
      limits: limitsAt(20),
    });
  });

  it("returns null when the instance has no usage limits", () => {
    expect(resolveThreadDetailsLimits(instanceId, [claudeInstance()], now)).toBeNull();
  });
});
