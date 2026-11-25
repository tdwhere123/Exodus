// @effect-diagnostics nodeBuiltinImport:off - runs the actual setup script in a temporary worktree.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as HostProcess from "@exodus/shared/HostProcess";
import { expect, it } from "vite-plus/test";

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "sets up a worktree without linking or replacing env files",
  () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-setup-test-"));
    try {
      const main = NodePath.join(root, "main");
      const worktree = NodePath.join(root, "worktree");
      const scripts = NodePath.join(worktree, "scripts", "dev");
      const bin = NodePath.join(root, "bin");
      const relay = NodePath.join("infra", "relay", ".env");
      for (const directory of [
        NodePath.join(main, "infra", "relay"),
        NodePath.join(worktree, "infra", "relay"),
        NodePath.join(worktree, "node_modules"),
        scripts,
        bin,
      ]) {
        NodeFS.mkdirSync(directory, { recursive: true });
      }
      const setupScript = NodePath.join(scripts, "setup-worktree.ts");
      NodeFS.copyFileSync(
        NodeURL.fileURLToPath(new URL("./setup-worktree.ts", import.meta.url)),
        setupScript,
      );
      NodeFS.writeFileSync(NodePath.join(bin, "vp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      NodeFS.writeFileSync(
        NodePath.join(worktree, "node_modules", ".modules.yaml"),
        JSON.stringify({ storeDir: root }),
      );
      NodeFS.writeFileSync(NodePath.join(main, ".env"), "EXODUS_FIXTURE=main\n");
      NodeFS.writeFileSync(NodePath.join(main, relay), "EXODUS_FIXTURE=main-relay\n");
      const localFixture = NodePath.join(root, "local-config");
      NodeFS.writeFileSync(localFixture, "EXODUS_FIXTURE=worktree-relay\n");
      const relayTarget = NodePath.join(worktree, relay);
      NodeFS.symlinkSync(localFixture, relayTarget);

      const result = NodeChildProcess.spawnSync(process.execPath, [setupScript], {
        cwd: worktree,
        encoding: "utf8",
        env: { EXODUS_PROJECT_ROOT: main, PATH: bin },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(NodeFS.existsSync(NodePath.join(worktree, ".exodus", "setup-done"))).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(worktree, ".env"))).toBe(false);
      expect(NodeFS.readlinkSync(relayTarget)).toBe(localFixture);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);
