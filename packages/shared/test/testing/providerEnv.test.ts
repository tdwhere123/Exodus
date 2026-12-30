import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

describe("provider test environment filter", () => {
  it("keeps explicit test settings and strips ambient credentials", async () => {
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    vi.stubEnv("EXODUS_TEST_PI_EXECUTABLE", "/tmp/pinned-pi");
    vi.stubEnv("EXODUS_DEV_AUTH_TOKEN", "must-not-survive");
    vi.stubEnv("EXODUS_MCP_BEARER_TOKEN", "must-not-survive");
    vi.stubEnv("EXODUS_TEST_HEADLESS_SHELL", "1");
    vi.stubEnv("EXODUS_TEST_DOCUMENT_EXPORT", "1");
    vi.stubEnv("EXODUS_TEST_DELEGATED_SCOPE", "1");

    vi.resetModules();
    await import("./providerEnv.ts");

    expect(process.env.EXODUS_TEST_PI_EXECUTABLE).toBe("/tmp/pinned-pi");
    expect(process.env.EXODUS_TEST_HEADLESS_SHELL).toBe("1");
    expect(process.env.EXODUS_TEST_DOCUMENT_EXPORT).toBe("1");
    expect(process.env.EXODUS_TEST_DELEGATED_SCOPE).toBe("1");
    expect(process.env).not.toHaveProperty("EXODUS_DEV_AUTH_TOKEN");
    expect(process.env).not.toHaveProperty("EXODUS_MCP_BEARER_TOKEN");
  });
});
