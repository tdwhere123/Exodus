// @effect-diagnostics nodeBuiltinImport:off - Parses checked-in CI and release configuration.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { fromYaml } from "@exodus/shared/schemaYaml";
import { expect, it } from "vite-plus/test";
import {
  assertBrowserFileCoverage,
  isolatedBrowserFiles,
} from "../../apps/web/scripts/verify-browser-coverage.ts";
type Step = {
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  "working-directory"?: string;
};
type Job = {
  steps: Step[];
  needs?: string[];
  "runs-on": string;
  "timeout-minutes": number;
  strategy?: { matrix?: { shard?: number[] } };
};
const load = (name: string) =>
  Schema.decodeSync(fromYaml(Schema.Unknown))(
    NodeFS.readFileSync(
      NodePath.resolve(import.meta.dirname, "../../.github/workflows", name),
      "utf8",
    ),
  ) as { jobs: Record<string, Job> };
const ci = load("ci.yml");
const release = load("release.yml");
const job = (workflow: { jobs: Record<string, Job> }, name: string): Job => {
  const result = workflow.jobs[name];
  if (!result) throw new Error(`Missing workflow job: ${name}`);
  return result;
};
const webContracts = [
  "Test Web unit shard",
  "Test Web browser shard",
  "Test frontend architecture performance",
  "Test cold gallery and domain crates",
  "Verify browser file coverage",
];
it("keeps release web coverage identical to CI without dropping the production boot witness", () => {
  for (const name of webContracts) {
    const reference = job(ci, "test_web").steps.find((step) => step.name === name);
    expect(reference, name).toBeDefined();
    expect(
      job(release, "test_web").steps.find((step) => step.name === name),
      name,
    ).toEqual(reference);
  }
  expect(
    job(release, "test_web").steps.find((step) => step.name === "Boot the built web client")?.run,
  ).toContain("verify-built-boot.ts");
  expect(job(release, "test_web").strategy?.matrix?.shard).toEqual(
    job(ci, "test_web").strategy?.matrix?.shard,
  );
  expect(job(release, "test_web")["timeout-minutes"]).toBeGreaterThanOrEqual(
    job(ci, "test_web")["timeout-minutes"],
  );
});
it("keeps release server shard coverage and timeout budget without replacing its runner", () => {
  expect(job(release, "test_server").strategy?.matrix?.shard).toEqual(
    job(ci, "test_server").strategy?.matrix?.shard,
  );
  expect(job(release, "test_server")["timeout-minutes"]).toBeGreaterThanOrEqual(
    job(ci, "test_server")["timeout-minutes"],
  );
  expect(job(release, "test_server")["runs-on"]).toBe("blacksmith-4vcpu-ubuntu-2404");
  expect(job(release, "test_web")["runs-on"]).toBe("blacksmith-8vcpu-ubuntu-2404");
});
it("requires the same exact-source native Windows witness before CI and release success", () => {
  expect(job(ci, "check").needs).toContain("windows_core");
  expect(job(release, "release").needs).toContain("windows_core");
  expect((job(release, "release") as Job & { if: string }).if).toContain(
    "needs.windows_core.result == 'success'",
  );
  const reusable = "./.github/workflows/windows-native-core.yml";
  expect(job(ci, "windows_core")).toMatchObject({
    uses: reusable,
    with: { ref: "${{ github.sha }}" },
  });
  expect(job(release, "windows_core")).toMatchObject({
    uses: reusable,
    with: { ref: "${{ needs.preflight.outputs.ref }}" },
  });
  const native = job(load("windows-native-core.yml"), "native");
  expect(native["runs-on"]).toBe("windows-2025");
  expect(native.steps.find((step) => step.name === "Checkout")).toMatchObject({
    with: { ref: "${{ inputs.ref }}", "persist-credentials": false },
  });
  const commands = native.steps.flatMap((step) => step.run ?? []).join("\n");
  expect(commands).toContain("git rev-parse HEAD");
  expect(commands).toContain("vp install --frozen-lockfile");
  for (const file of [
    "piBundledConversation.integration.test.ts",
    "piMainTools.integration.test.ts",
    "piToolCeiling.integration.test.ts",
    "desktopShell.lifecycle.test.ts",
    "nativeProcessAdmission.test.ts",
    "windows-native-search.integration.test.ts",
  ])
    expect(commands).toContain(file);
  expect(
    native.steps.find((step) => step.run?.includes("windows-native-search.integration.test.ts"))
      ?.env?.CI_NATIVE_WINDOWS_SEARCH_WITNESS,
  ).toBe("1");
  expect(commands).not.toMatch(/dist:desktop|build-desktop-artifact|workflow run|gh release/);
});

it("runs the same real frozen dependency deploy gate in release quality and CI", () => {
  const gate = "Verify frozen runtime production closures";
  const ciGate = job(ci, "release_smoke").steps.find((step) => step.name === gate);
  expect(ciGate?.run).toBe("node scripts/distribution/release/verify-frozen-runtime-deploy.ts");
  expect(job(release, "quality").steps.find((step) => step.name === gate)).toEqual(ciGate);
  expect(job(release, "release").needs).toContain("quality");
  expect((job(release, "release") as Job & { if: string }).if).toContain(
    "needs.quality.result == 'success'",
  );
});

it("keeps Windows editions independent, with native verification before coherent publication", () => {
  const desktop = load("release-desktop.yml");
  const variants = [
    ["desktop_win_x64", "x64", "native", true],
    ["desktop_win_arm64", "arm64", "native", true],
    ["desktop_win_wsl2_x64", "x64", "wsl2", false],
    ["desktop_win_wsl2_arm64", "arm64", "wsl2", false],
  ] as const;
  for (const [name, arch, windowsVariant, cliArchive] of variants) {
    const target = job(release, name) as Job & { with: Record<string, unknown> };
    expect(target.with).toMatchObject({
      arch,
      windows_variant: windowsVariant,
      cli_archive: cliArchive,
    });
    expect(target.needs).not.toContain("desktop_linux_x64");
    expect(target.needs).not.toContain("desktop_linux_arm64");
    expect(job(release, "release").needs).toContain(name);
    expect((job(release, "release") as Job & { if: string }).if).toContain(
      `needs.${name}.result == 'success'`,
    );
  }
  const build = job(desktop, "build");
  const verify = job(desktop, "verify");
  expect(build.steps.find((step) => step.name === "Launch check")?.run).toContain(
    'bash .github/scripts/detach-dmg.sh "$mount"',
  );
  for (const stepName of [
    "Wait for Linux CLI archive",
    "Download Linux CLI archive for WSL",
    "Record exact WSL2 runtime archive",
  ]) {
    expect(build.steps.find((step) => step.name === stepName)?.if).toBe(
      "inputs.windows_variant == 'wsl2'",
    );
  }
  expect(String(build["timeout-minutes"])).toContain("inputs.windows_variant == 'wsl2'");
  expect(build.steps.find((step) => step.name === "Upload resource monitor")?.if).toBe(
    "inputs.windows_variant != 'wsl2'",
  );
  const artifacts = (step: Step | undefined) =>
    (step as (Step & { with?: { name?: string } }) | undefined)?.with?.name;
  expect(artifacts(build.steps.find((step) => step.name === "Upload build artifacts"))).toEqual(
    artifacts(verify.steps.find((step) => step.name === "Download exact desktop installer")),
  );
  expect(artifacts(build.steps.find((step) => step.name === "Upload verification inputs"))).toEqual(
    artifacts(verify.steps.find((step) => step.name === "Download verification inputs")),
  );
  expect(artifacts(build.steps.find((step) => step.name === "Upload build artifacts"))).toContain(
    "-wsl2",
  );
  const signature = verify.steps.find(
    (step) => step.name === "Verify exact installer bytes and signature",
  )?.run;
  expect(signature).toContain("Get-AuthenticodeSignature -LiteralPath");
  expect(signature).toContain("Get-FileHash -LiteralPath");
  expect(signature).toContain("verify/check-publisher.cjs");
  const native = verify.steps.find((step) => step.name === "Verify packaged natives")?.run;
  expect(native).toContain("--windows-variant");
  expect(native).toContain("--expected-wsl-sha256");
});

it("partitions the browser suite across exactly sixteen ordinary batches and two disjoint isolated files", () => {
  const web = job(ci, "test_web");
  const runners = web.strategy?.matrix?.shard ?? [];
  expect(runners).toEqual([1, 2, 3, 4]);
  const ordinary = web.steps.find((step) => step.name === "Test Web browser shard")!;
  const batches = Number(ordinary.env?.BROWSER_BATCHES);
  expect(batches).toBe(4);
  expect(ordinary.run).toContain("shard=$((JOB_SHARD + batch * JOB_TOTAL))");
  expect(ordinary.run).toContain("total=$((BROWSER_BATCHES * JOB_TOTAL))");
  expect(ordinary.run).toContain("|| failed=1");
  expect(ordinary.run).toContain('exit "$failed"');
  expect(
    runners
      .flatMap((shard) =>
        Array.from({ length: batches }, (_, batch) => shard + batch * runners.length),
      )
      .sort((a, b) => a - b),
  ).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
  expect([...ordinary.run!.matchAll(/--exclude\s+(\S+)/g)].map((match) => match[1])).toEqual([
    ...isolatedBrowserFiles,
  ]);
  const isolatedNames = [
    "Test frontend architecture performance",
    "Test cold gallery and domain crates",
  ];
  for (const [index, name] of isolatedNames.entries()) {
    const step = web.steps.find((step) => step.name === name)!;
    expect(step.run).toBe(
      `vp test run --project browser --no-file-parallelism --maxWorkers 1 ${isolatedBrowserFiles[index]}`,
    );
    expect(step.if).toContain(`matrix.shard == ${index + 1}`);
  }
  expect(web.steps.find((step) => step.name === "Verify browser file coverage")?.run).toBe(
    "node apps/web/scripts/verify-browser-coverage.ts",
  );
});
it("rejects omissions, duplicates and extra isolated browser files", () => {
  const other = "test/ordinary.browser.test.tsx";
  const full = [other, ...isolatedBrowserFiles];
  const isolated = isolatedBrowserFiles.map((file) => [file]);
  expect(() => assertBrowserFileCoverage({ full, ordinary: [other], isolated })).not.toThrow();
  expect(() => assertBrowserFileCoverage({ full, ordinary: [], isolated })).toThrow();
  expect(() =>
    assertBrowserFileCoverage({ full, ordinary: [other, isolatedBrowserFiles[0]], isolated }),
  ).toThrow();
  expect(() => assertBrowserFileCoverage({ full, ordinary: [other, other], isolated })).toThrow();
  expect(() =>
    assertBrowserFileCoverage({ full, ordinary: [other], isolated: [...isolated, [other]] }),
  ).toThrow();
  expect(() =>
    assertBrowserFileCoverage({ full, ordinary: [other], isolated: [[other], isolated[1]!] }),
  ).toThrow();
});
