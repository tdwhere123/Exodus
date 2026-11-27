import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { canMaintainEnvironment, findEnvironmentUpdate } from "./environment-maintenance";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("environment maintenance access", () => {
  it("requires a connected authenticated session with operate permission", () => {
    const session = {
      authenticated: true,
      auth: {
        policy: "remote-reachable" as const,
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "session",
      },
      scopes: [AuthOrchestrationOperateScope],
    };
    expect(canMaintainEnvironment(session, true)).toBe(true);
    expect(canMaintainEnvironment(session, false)).toBe(false);
    expect(canMaintainEnvironment({ ...session, authenticated: false }, true)).toBe(false);
    expect(canMaintainEnvironment({ ...session, scopes: [] }, true)).toBe(false);
    const { scopes: _, ...legacy } = session;
    expect(canMaintainEnvironment(legacy, true)).toBe(false);
    expect(canMaintainEnvironment(null, true)).toBe(false);
  });

  it.each([
    { permissions: ["environment:maintain"], expected: true },
    { permissions: ["providers:manage"], expected: false },
    { permissions: [], expected: false },
  ] as const)(
    "honors exact permissions over legacy scopes: $permissions",
    ({ permissions, expected }) => {
      expect(
        canMaintainEnvironment(
          {
            authenticated: true,
            auth: {
              policy: "remote-reachable",
              bootstrapMethods: [],
              sessionMethods: [],
              sessionCookieName: "session",
              serverUpdateScope: "environment:maintain",
            },
            scopes: ["orchestration:operate"],
            permissions,
          },
          true,
        ),
      ).toBe(expected);
    },
  );
});

describe("environment release checks", () => {
  const signal = new AbortController().signal;

  it.each(["1.0.0-nightly.20260923.1", "1.0.0", "1.0.0-preview.20260923.1"])(
    "reports release checks as unavailable for %s without a release source",
    async (version) => {
      vi.stubEnv("EXPO_PUBLIC_EXODUS_RELEASES_PAGE_URL", "");
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);
      await expect(findEnvironmentUpdate(version, signal)).resolves.toEqual({
        status: "unconfigured",
        targetVersion: null,
      });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("checks the configured release source for the stable version", async () => {
    vi.stubEnv("EXPO_PUBLIC_EXODUS_RELEASES_PAGE_URL", "https://releases.example.test/releases");
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ tag_name: "v1.1.0" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await findEnvironmentUpdate("1.0.0", signal)).toEqual({
      status: "checked",
      targetVersion: "1.1.0",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://releases.example.test/releases/latest", {
      signal,
      headers: { Accept: "application/json" },
    });
  });

  it("checks the configured index when the release feed has no preview", async () => {
    vi.stubEnv("EXPO_PUBLIC_EXODUS_RELEASES_PAGE_URL", "https://releases.example.test/releases");
    vi.stubEnv("EXPO_PUBLIC_EXODUS_RELEASE_REPOSITORY", "example/releases");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("<feed/>"))
      .mockResolvedValueOnce(Response.json([{ tag_name: "v1.0.1-preview.20260923.1" }]));
    vi.stubGlobal("fetch", fetchMock);

    expect(await findEnvironmentUpdate("1.0.0-preview.20260923.1", signal)).toEqual({
      status: "checked",
      targetVersion: "1.0.1-preview.20260923.1",
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/example/releases/releases?per_page=100&page=1",
      { signal, headers: { Accept: "application/vnd.github+json" } },
    );
  });
});
