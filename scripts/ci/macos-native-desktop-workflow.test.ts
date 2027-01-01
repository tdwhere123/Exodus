// @effect-diagnostics nodeBuiltinImport:off - Reads the checked-in workflow file.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { fromYaml } from "@exodus/shared/schemaYaml";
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

type MatrixRow = { arch: string; runner: string; journey?: string };
type WorkflowStep = { name?: string; run?: string; uses?: string; with?: Record<string, unknown> };
type NativeJob = {
  needs?: string[];
  strategy: { matrix: { include: MatrixRow[] } };
  steps: WorkflowStep[];
};
const nativeWorkflow = () =>
  Schema.decodeSync(fromYaml(Schema.Unknown))(
    NodeFS.readFileSync(
      NodePath.join(repoRoot, ".github/workflows/macos-native-desktop.yml"),
      "utf8",
    ),
  ) as { jobs: { native_build: NativeJob; native_journey: NativeJob } };

it("builds once per actual Darwin architecture and preserves both fresh-runner installed journeys", () => {
  const { native_build: builds, native_journey: journeys } = nativeWorkflow().jobs;
  const architectures = [
    { runner: "macos-15-intel", arch: "x64" },
    { runner: "macos-15", arch: "arm64" },
  ] as const;
  expect(builds.strategy.matrix.include).toEqual(architectures);
  expect(journeys.needs).toEqual(["native_build"]);
  expect(
    journeys.strategy.matrix.include.map(({ arch, runner, journey }) => ({
      arch,
      runner,
      journey,
    })),
  ).toEqual([
    { ...architectures[0], journey: "basic" },
    { ...architectures[1], journey: "basic" },
    { ...architectures[0], journey: "main-stop" },
    { ...architectures[1], journey: "main-stop" },
  ]);
  const buildRuns = builds.steps.flatMap((step) => step.run ?? []).join("\n");
  const journeyRuns = journeys.steps.flatMap((step) => step.run ?? []).join("\n");
  expect(buildRuns.match(/build-desktop-artifact\.ts/g)).toHaveLength(1);
  expect(journeyRuns).not.toContain("build-desktop-artifact.ts");
  for (const file of [
    "PersonaFilesystem.test.ts",
    "piBundledConversation.integration.test.ts",
    "piMainTools.integration.test.ts",
    "piSkillFiles.integration.test.ts",
    "nativeProcessAdmission.test.ts",
    "managedLaunch.test.ts",
    "GitVcsExec.test.ts",
    "desktopShell.lifecycle.test.ts",
    "mcpInjection.test.ts",
    "transportGuard.test.ts",
    "status.test.ts",
  ])
    expect(buildRuns).toContain(file);
  expect(journeyRuns).toContain("--macos-installed-main-stop");
  expect(journeyRuns).toContain("--macos-installed-roundtrip");
  expect(journeyRuns).toContain("check-macos-bundled-persona.mjs");
  expect(journeyRuns).toContain('bash .github/scripts/detach-dmg.sh "$mount"');
});

it("transfers one same-run architecture artifact and requires its revision and digest before mounting", () => {
  const { native_build: builds, native_journey: journeys } = nativeWorkflow().jobs;
  const upload = builds.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
  const download = journeys.steps.find((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  expect(upload?.with?.name).toBe("macos-native-dmg-${{ matrix.arch }}");
  expect(download?.with?.name).toBe(upload?.with?.name);
  expect(upload?.with?.["retention-days"]).toBe(1);
  expect(upload?.with?.["if-no-files-found"]).toBe("error");
  expect(download?.with?.["run-id"]).toBeUndefined();
  const verifyIndex = journeys.steps.findIndex(
    (step) => step.name === "Require the build revision, architecture and DMG contents to match",
  );
  const installIndex = journeys.steps.findIndex((step) =>
    step.name?.startsWith("Install a disposable DMG copy"),
  );
  expect(verifyIndex).toBeGreaterThan(-1);
  expect(installIndex).toBeGreaterThan(verifyIndex);
  expect(journeys.steps[verifyIndex]?.run).toContain("shasum -a 256");
  expect(journeys.steps[verifyIndex]?.run).toContain('cmp - "$transfer/witness.txt"');
});

// Exercise the actual shared release script with isolated shell functions, never a real disk.
it.skipIf(NodeProcess.platform === "win32").each([
  ["immediate", 0, 1],
  ["busy-once", 0, 2],
  ["busy-always", 16, 3],
  ["other", 2, 1],
  ["signal", 143, 1],
] as const)("detaches DMG with bounded busy-only retries (%s)", (mode, exitCode, attempts) => {
  const stub = `
mode="$2"
export mode
hdiutil() {
  [[ "$1" == detach && "$2" == fixture-mount ]] || return 99
  printf 'attempt=%s\\n' "$attempt" >&2
  case "$mode" in
    busy-once)
      if [[ "$attempt" == 1 ]]; then echo 'Resource busy' >&2; return 16; fi ;;
    busy-always) echo 'Resource busy' >&2; return 16 ;;
    other) echo 'Invalid target' >&2; return 2 ;;
    signal) echo 'Resource busy' >&2; return 143 ;;
  esac
  echo 'Detached'
}
sleep() { [[ "$1" == 2 ]]; }
export -f hdiutil sleep
bash "$1" fixture-mount`;
  const result = NodeChildProcess.spawnSync(
    "bash",
    [
      "-eo",
      "pipefail",
      "-c",
      stub,
      "--",
      NodePath.join(repoRoot, ".github/scripts/detach-dmg.sh"),
      mode,
    ],
    { encoding: "utf8" },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(exitCode);
  expect((result.stdout + result.stderr).match(/attempt=\d+/g) ?? []).toHaveLength(attempts);
  expect(result.stderr.match(/retry \d+\/2/g) ?? []).toHaveLength(attempts - 1);
});
