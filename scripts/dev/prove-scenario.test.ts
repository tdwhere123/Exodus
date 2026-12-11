// @effect-diagnostics nodeBuiltinImport:off - discovery uses e2e's installed glob walker on the real config tree.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveCheckoutScript } from "../scenarios/shell.ts";
import {
  buildProof,
  E2E_CONFIG_FROM_SCRIPTS,
  proveE2eOutputDir,
  proveE2eReportPath,
  proveE2eRunArgs,
  readSide,
} from "./prove-scenario.ts";

const report = (
  exitCode: number,
  error?: { code: string; message: string },
  status = error ? "failed" : "passed",
) => ({
  run: {
    results: [
      { titlePath: ["Another scenario the run did not select"], attempts: [] },
      {
        titlePath: ["Tab reaches the submit button"],
        attempts: [
          {
            status,
            steps: [
              { api: "app.open", label: "/pair#token=secret", status: "passed" },
              { api: "expect.toBeFocused", label: "Continue", status: error ? "failed" : "passed" },
            ],
            ...(error === undefined ? {} : { error }),
            artifacts: [
              { kind: "screenshot", path: "tab/attempt-1/screenshots/001-after-tab.png" },
              { kind: "video", path: "tab/attempt-1/video/video.webm" },
            ],
          },
        ],
      },
    ],
  },
});

const passed = report(0);
const failed = report(1, { code: "ASSERTION_FAILED", message: "expected: focused" });
// The control the scenario clicks is missing: the scenario is broken, the bug is not shown.
const brokenScenario = report(1, { code: "LOCATOR_NOT_FOUND", message: "no node" });
// A file with two tests: the first passes, so reading only it would hide the second.
const twoTests = { run: { results: [...passed.run.results, ...failed.run.results] } };
// e2e exits 0 when the test skips itself at runtime.
const skipped = report(0, undefined, "skipped");

describe("prove-scenario", () => {
  it.each([
    { base: failed, head: passed, failsOnBase: true, passesOnHead: true, verdict: /^Proven/ },
    // A "fix" for behavior that never happens: the scenario must fail before it can prove.
    {
      base: passed,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /passes on base/,
    },
    { base: failed, head: failed, failsOnBase: true, passesOnHead: false, verdict: /still fails/ },
    {
      base: brokenScenario,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /could not run on base/,
    },
    {
      base: failed,
      head: skipped,
      failsOnBase: true,
      passesOnHead: false,
      verdict: /could not run on head/,
    },
    {
      base: failed,
      head: twoTests,
      failsOnBase: true,
      passesOnHead: false,
      verdict: /could not run on head .*exactly one/,
    },
    // e2e writes no report when the app does not start.
    {
      base: undefined,
      head: passed,
      failsOnBase: false,
      passesOnHead: true,
      verdict: /could not run on base/,
    },
  ])("reports $verdict", (row) => {
    const proof = buildProof(
      readSide("aaaaaaaaaaaa", "/out/base/results", row.base),
      readSide("bbbbbbbbbbbb", "/out/head/results", row.head),
      (path) => path,
    );
    expect(proof).toMatchObject({ failsOnBase: row.failsOnBase, passesOnHead: row.passesOnHead });
    expect(proof.verdict).toMatch(row.verdict);
  });

  it("tells a scenario that stopped from an app that did not start", () => {
    const side = (report: Parameters<typeof readSide>[2]) =>
      readSide("aaaaaaaaaaaa", "/out/base/results", report);
    const head = readSide("bbbbbbbbbbbb", "/out/head/results", passed);
    // A control the scenario did not find: the app ran, so the scenario is what needs fixing.
    const stopped = buildProof(side(brokenScenario), head, (path) => path);
    expect(stopped.couldNotRun).toBe("scenario");
    expect(stopped.verdict).toMatch(/fix the scenario/);
    const noApp = buildProof(side(undefined), head, (path) => path);
    expect(noApp.couldNotRun).toBe("app");
    expect(noApp.verdict).not.toMatch(/fix the scenario/);
    expect(buildProof(side(failed), head, (path) => path).couldNotRun).toBeNull();
  });

  it("labels captures with their side and commit and keeps the pairing token out", () => {
    const proof = buildProof(
      readSide("aaaaaaaaaaaa", "/out/base/results", failed),
      readSide("bbbbbbbbbbbb", "/out/head/results", passed),
      (path) => `https://files.example${path}`,
    );
    expect(proof.markdown).toContain("|  | Base `aaaaaaaaaa` | Head `bbbbbbbbbb` |");
    expect(proof.markdown).toContain(
      "![Base aaaaaaaaaa: after tab](https://files.example/out/base/results/tab/attempt-1/screenshots/001-after-tab.png)",
    );
    expect(proof.videos).toEqual([
      "/out/base/results/tab/attempt-1/video/video.webm",
      "/out/head/results/tab/attempt-1/video/video.webm",
    ]);
    expect(JSON.stringify(proof)).not.toContain("secret");
  });

  it("discovers every scenario with the real e2e config and aligns --output with the report reader", async () => {
    const scriptsRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("..", import.meta.url)));
    const e2eEntry = import.meta.resolve("e2e");
    const { discoverConfig } = (await import(new URL("./config/load.js", e2eEntry).href)) as {
      discoverConfig: (
        cwd: string,
        explicitPath?: string,
      ) => { configPath: string; projectRoot: string };
    };
    const { discoverFiles } = (await import(new URL("./internal/globs.js", e2eEntry).href)) as {
      discoverFiles: (root: string, patterns: ReadonlyArray<string>) => Array<string>;
    };

    const discovered = discoverConfig(scriptsRoot, E2E_CONFIG_FROM_SCRIPTS);
    expect(discovered.configPath).toBe(NodePath.join(scriptsRoot, E2E_CONFIG_FROM_SCRIPTS));
    expect(discovered.projectRoot).toBe(NodePath.join(scriptsRoot, "scenarios"));

    const configSource = await NodeFSP.readFile(discovered.configPath, "utf8");
    expect(configSource).toMatch(/tests:\s*"\*\*\/\*\.e2e\.ts"/);

    const files = discoverFiles(discovered.projectRoot, ["**/*.e2e.ts"]).filter((file) =>
      file.endsWith(".e2e.ts"),
    );
    // T02 retired scheduledTasks.upsert and its legacy webhook delivery-log journey.
    expect(files).toHaveLength(113);
    expect(files.some((file) => file.endsWith("/webhook-log-keeps-whole-emoji.e2e.ts"))).toBe(
      false,
    );

    const outputDir = proveE2eOutputDir(scriptsRoot, "base");
    const args = proveE2eRunArgs("/abs/scripts/scenarios/name.e2e.ts", "web", outputDir);
    const outputFlag = args[args.indexOf("--output") + 1];
    expect(args[args.indexOf("--config") + 1]).toBe(E2E_CONFIG_FROM_SCRIPTS);
    expect(outputFlag).toBe(outputDir);
    expect(outputFlag).toBe(NodePath.join(discovered.projectRoot, ".e2e", "prove", "base"));
    expect(proveE2eReportPath(scriptsRoot, "base")).toBe(NodePath.join(outputFlag!, "report.json"));
  });

  it.effect("resolves launcher scripts across both grouped and legacy base-commit layouts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prove-checkout-layout-" });
      const grouped = path.join(tempDir, "grouped");
      const legacy = path.join(tempDir, "legacy");
      yield* fs.makeDirectory(path.join(grouped, "scripts", "dev"), { recursive: true });
      yield* fs.makeDirectory(path.join(grouped, "scripts", "mobile"), { recursive: true });
      yield* fs.writeFileString(path.join(grouped, "scripts", "dev", "dev-runner.ts"), "");
      yield* fs.writeFileString(
        path.join(grouped, "scripts", "mobile", "mobile-native-client.ts"),
        "",
      );
      yield* fs.makeDirectory(path.join(legacy, "scripts"), { recursive: true });
      yield* fs.writeFileString(path.join(legacy, "scripts", "dev-runner.ts"), "");
      yield* fs.writeFileString(path.join(legacy, "scripts", "mobile-native-client.ts"), "");

      expect(
        yield* resolveCheckoutScript(grouped, [
          "scripts/dev/dev-runner.ts",
          "scripts/dev-runner.ts",
        ]),
      ).toBe("scripts/dev/dev-runner.ts");
      expect(
        yield* resolveCheckoutScript(legacy, [
          "scripts/dev/dev-runner.ts",
          "scripts/dev-runner.ts",
        ]),
      ).toBe("scripts/dev-runner.ts");
      expect(
        yield* resolveCheckoutScript(grouped, [
          "scripts/mobile/mobile-native-client.ts",
          "scripts/mobile-native-client.ts",
        ]),
      ).toBe("scripts/mobile/mobile-native-client.ts");
      expect(
        yield* resolveCheckoutScript(legacy, [
          "scripts/mobile/mobile-native-client.ts",
          "scripts/mobile-native-client.ts",
        ]),
      ).toBe("scripts/mobile-native-client.ts");
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
