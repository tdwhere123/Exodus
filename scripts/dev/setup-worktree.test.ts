// @effect-diagnostics nodeBuiltinImport:off - runs the actual setup script in a temporary worktree.
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

it.skipIf(process.platform === "win32")(
  "sets up a worktree without linking or replacing env files",
  () => {
    const root = FS.mkdtempSync(Path.join(OS.tmpdir(), "exodus-setup-test-"));
    try {
      const main = Path.join(root, "main");
      const worktree = Path.join(root, "worktree");
      const scripts = Path.join(worktree, "scripts", "dev");
      const bin = Path.join(root, "bin");
      const relay = Path.join("infra", "relay", ".env");
      for (const directory of [
        Path.join(main, "infra", "relay"),
        Path.join(worktree, "infra", "relay"),
        Path.join(worktree, "node_modules"),
        scripts,
        bin,
      ]) {
        FS.mkdirSync(directory, { recursive: true });
      }
      const setupScript = Path.join(scripts, "setup-worktree.ts");
      FS.copyFileSync(fileURLToPath(new URL("./setup-worktree.ts", import.meta.url)), setupScript);
      FS.writeFileSync(Path.join(bin, "vp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      FS.writeFileSync(
        Path.join(worktree, "node_modules", ".modules.yaml"),
        JSON.stringify({ storeDir: root }),
      );
      FS.writeFileSync(Path.join(main, ".env"), "EXODUS_FIXTURE=main\n");
      FS.writeFileSync(Path.join(main, relay), "EXODUS_FIXTURE=main-relay\n");
      const localFixture = Path.join(root, "local-config");
      FS.writeFileSync(localFixture, "EXODUS_FIXTURE=worktree-relay\n");
      const relayTarget = Path.join(worktree, relay);
      FS.symlinkSync(localFixture, relayTarget);

      const result = ChildProcess.spawnSync(process.execPath, [setupScript], {
        cwd: worktree,
        encoding: "utf8",
        env: { EXODUS_PROJECT_ROOT: main, PATH: bin },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(FS.existsSync(Path.join(worktree, ".exodus", "setup-done"))).toBe(true);
      expect(FS.existsSync(Path.join(worktree, ".env"))).toBe(false);
      expect(FS.readlinkSync(relayTarget)).toBe(localFixture);
    } finally {
      FS.rmSync(root, { recursive: true, force: true });
    }
  },
);
