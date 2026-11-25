// @effect-diagnostics nodeBuiltinImport:off - exercises Vite against on-disk env fixtures.
import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "vite";
import { expect, it, vi } from "vite-plus/test";

it("ignores env files while retaining explicitly configured Vite values", async () => {
  const root = await FS.mkdtemp(Path.join(OS.tmpdir(), "exodus-vite-env-"));
  vi.stubEnv("VITE_EXODUS_SECRET", undefined);
  vi.stubEnv("BROWSER_ARGS", undefined);
  vi.stubEnv("VITE_DEV_SERVER_URL", "http://127.0.0.1:4100");
  vi.stubEnv("VITE_RELEASE_CHANNEL", "preview");
  vi.stubEnv("EXODUS_BUILT_DEV", "0");
  try {
    await FS.writeFile(
      Path.join(root, ".env"),
      [
        "VITE_EXODUS_SECRET=leaked",
        "VITE_DEV_SERVER_URL=http://file-only.example",
        "BROWSER_ARGS=from-file",
      ].join("\n"),
    );

    const config = await resolveConfig(
      {
        root,
        configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
        mode: "development",
      },
      "serve",
    );

    expect(config.envDir).toBe(false);
    expect(config.env).not.toHaveProperty("VITE_EXODUS_SECRET");
    expect(process.env.BROWSER_ARGS).toBeUndefined();
    expect(config.env.VITE_DEV_SERVER_URL).toBe("http://127.0.0.1:4100");
    expect(config.define?.["import.meta.env.VITE_RELEASE_CHANNEL"]).toBe('"preview"');
  } finally {
    vi.unstubAllEnvs();
    await FS.rm(root, { recursive: true, force: true });
  }
});
