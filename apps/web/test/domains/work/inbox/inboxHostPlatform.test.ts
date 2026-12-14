import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
} from "@exodus/client-runtime/host/connection";
import type {
  DesktopEnvironmentBootstrap,
  ExecutionEnvironmentPlatformOs,
} from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";

import { resolveInboxHostPlatform } from "~/domains/work/inbox/sources/inboxHostPlatform";

const host = EnvironmentId.make("exodus-fixture:local");
const otherHost = EnvironmentId.make("exodus-fixture:remote");
const route = {
  httpBaseUrl: "http://127.0.0.1:6433/",
  wsBaseUrl: "ws://127.0.0.1:6433/",
};
const primary = new PrimaryConnectionTarget({ environmentId: host, label: "Primary", ...route });
const wsl = {
  ...route,
  id: "primary",
  label: "A label does not confer identity",
  runningDistro: "Ubuntu",
};

function snapshot(os: ExecutionEnvironmentPlatformOs) {
  return {
    entry: { target: primary, profile: Option.none() },
    connection: { phase: "connected" as const },
    serverConfig: { environment: { environmentId: host, platform: { os, arch: "x64" as const } } },
  };
}

it("uses the verified connected Host OS, not browser/label/platform from a different Host", () => {
  const ipc = vi.fn(() => [wsl]);
  expect(resolveInboxHostPlatform(host, snapshot("windows"), ipc)).toBe("windows");
  expect(resolveInboxHostPlatform(host, snapshot("darwin"), ipc)).toBe("darwin");
  expect(resolveInboxHostPlatform(host, snapshot("unknown"), ipc)).toBeNull();
  expect(resolveInboxHostPlatform(otherHost, snapshot("linux"), ipc)).toBeNull();
  expect(
    resolveInboxHostPlatform(host, { ...snapshot("linux"), connection: { phase: "offline" } }, ipc),
  ).toBeNull();
  expect(ipc).not.toHaveBeenCalled();
});

it("calls Linux WSL only with exact local backend routes and an explicit running distro", () => {
  expect(resolveInboxHostPlatform(host, snapshot("linux"), () => [wsl])).toBe("wsl");
  for (const invalid of [
    { ...wsl, runningDistro: null, label: "WSL" },
    { ...wsl, httpBaseUrl: "http://127.0.0.1:6999" },
    { ...wsl, wsBaseUrl: "ws://127.0.0.1:6999" },
    { ...wsl, id: "wsl:other" },
  ]) {
    expect(resolveInboxHostPlatform(host, snapshot("linux"), () => [invalid])).toBe("linux");
  }
  expect(resolveInboxHostPlatform(host, snapshot("linux"), () => [])).toBe("linux");
});

it("requires an exact scoped desktop-local bearer profile before showing WSL on a second Host", () => {
  const config = { connectionId: "local:wsl:Ubuntu", environmentId: host, label: "Secondary" };
  const target = new BearerConnectionTarget(config);
  const profile = new BearerConnectionProfile({ ...config, ...route });
  const ipc = (): DesktopEnvironmentBootstrap[] => [{ ...wsl, id: "wsl:Ubuntu" }];
  expect(
    resolveInboxHostPlatform(
      host,
      {
        ...snapshot("linux"),
        entry: { target, profile: Option.some(profile) },
      },
      ipc,
    ),
  ).toBe("wsl");
  expect(
    resolveInboxHostPlatform(
      host,
      {
        ...snapshot("linux"),
        entry: {
          target,
          profile: Option.some(
            new BearerConnectionProfile({
              ...config,
              ...route,
              environmentId: otherHost,
            }),
          ),
        },
      },
      ipc,
    ),
  ).toBe("linux");
});
