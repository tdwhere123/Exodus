import { afterEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({ APP_VARIANT: process.env.APP_VARIANT }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.exodus.exodus", "exodus"],
  ["development", "com.exodus.exodus.dev", "exodus-dev"],
  ["preview", "com.exodus.exodus.preview", "exodus-preview"],
  ["production", "com.exodus.exodus", "exodus"],
])(
  "keeps the iOS and Android identifiers for APP_VARIANT=%j",
  async (value, identifier, scheme) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.scheme).toBe(scheme);
    expect(config.ios?.associatedDomains ?? []).toEqual([]);
    expect(config.android?.intentFilters ?? []).toEqual([]);
  },
);

it("explains what connecting over the local network enables in Exodus", async () => {
  const config = await loadConfig("production");
  expect(config.ios?.infoPlist?.NSLocalNetworkUsageDescription).toBe(
    "Exodus uses your local network to connect to your computer so you can continue the same conversations on this device.",
  );
});
