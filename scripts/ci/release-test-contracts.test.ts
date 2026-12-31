// @effect-diagnostics nodeBuiltinImport:off - Parses checked-in CI and release configuration.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { fromYaml } from "@exodus/shared/schemaYaml";
import { expect, it } from "vite-plus/test";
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
it("aggregates the native Windows witness in the required Check without creating an installer", () => {
  expect(job(ci, "check").needs).toContain("windows_core");
  expect(job(ci, "windows_core")["runs-on"]).toBe("windows-2025");
  const commands = job(ci, "windows_core")
    .steps.flatMap((step) => step.run ?? [])
    .join("\n");
  expect(commands).toContain("piBundledConversation.integration.test.ts");
  expect(commands).toContain("desktopShell.lifecycle.test.ts");
  expect(commands).toContain("windows-native-search.integration.test.ts");
  expect(
    job(ci, "windows_core").steps.find((step) =>
      step.run?.includes("windows-native-search.integration.test.ts"),
    )?.env?.CI_NATIVE_WINDOWS_SEARCH_WITNESS,
  ).toBe("1");
  expect(commands).not.toMatch(/dist:desktop|build-desktop-artifact|workflow run|gh release/);
});
