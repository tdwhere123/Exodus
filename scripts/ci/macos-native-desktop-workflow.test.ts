// @effect-diagnostics nodeBuiltinImport:off - Reads the checked-in workflow file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

const repoRoot = NodePath.resolve(import.meta.dirname, "../..");

it("runs the Pi launch policy tests with the root config so the 60s project timeout applies", () => {
  const workflow = NodeFS.readFileSync(
    NodePath.join(repoRoot, ".github/workflows/macos-native-desktop.yml"),
    "utf8",
  );
  const step = workflow
    .split("\n")
    .find((line) => line.includes("test/server/protocol/mcpInjection.test.ts"));
  expect(step).toBeDefined();
  // Without --config the package directory falls back to Vitest's 5s default timeout.
  expect(step).toContain("--config ../../../vite.config.ts");
});
