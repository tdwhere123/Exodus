import { describe, expect, it } from "vite-plus/test";
import { runtimeDeployArgs, verifyRuntimeResolutionSubset } from "./frozen.ts";

const graph = (packages: string) => `lockfileVersion: '9.0'
importers:
  .: {}
packages:
${packages}
`;
const packageRecord = (name: string, integrity: string) =>
  `  '${name}':\n    resolution: {integrity: ${integrity}}\n`;
const manager = graph(
  packageRecord("pnpm@12.14.0", "sha512-manager") +
    packageRecord("@pnpm/exe.linux-x64@12.14.0", "sha512-manager-bin"),
);

describe("frozen runtime materialization", () => {
  it("uses the same pinned root deploy operation for real materialization, with explicit target and layout", () => {
    expect(
      runtimeDeployArgs({
        kind: "server",
        platform: "linux",
        arch: "arm64",
        destination: "/tmp/stage",
      }),
    ).toEqual([
      "--filter",
      "@exodus/runtime-stage-server",
      "deploy",
      "--prod",
      "--frozen-lockfile",
      "--node-linker",
      "hoisted",
      "--os",
      "linux",
      "--cpu",
      "arm64",
      "--libc",
      "glibc",
      "--",
      "/tmp/stage",
    ]);
    expect(
      runtimeDeployArgs({
        kind: "desktop",
        platform: "win",
        arch: "x64",
        destination: "C:\\stage",
      }),
    ).toEqual([
      "--filter",
      "@exodus/runtime-stage-desktop",
      "deploy",
      "--prod",
      "--frozen-lockfile",
      "--node-linker",
      "isolated",
      "--os",
      "win32",
      "--cpu",
      "x64",
      "--",
      "C:\\stage",
    ]);
    expect(
      runtimeDeployArgs({
        kind: "merged",
        platform: "mac",
        arch: "universal",
        destination: "/tmp/mac",
      }),
    ).toEqual([
      "--filter",
      "@exodus/runtime-stage-merged",
      "deploy",
      "--prod",
      "--frozen-lockfile",
      "--node-linker",
      "isolated",
      "--os",
      "darwin",
      "--cpu",
      "arm64,x64",
      "--",
      "/tmp/mac",
    ]);
  });

  it("accepts only an exact root-derived resolution subset including manager-document handling", () => {
    const first = packageRecord("native@1.0.0", "sha512-a");
    const root =
      "---\n" + manager + "---\n" + graph(first + packageRecord("unused@2.0.0", "sha512-b"));
    expect(verifyRuntimeResolutionSubset(root, graph(first))).toBe(true);
    expect(verifyRuntimeResolutionSubset(root, "---\n" + manager + "---\n" + graph(first))).toBe(
      true,
    );
    expect(
      verifyRuntimeResolutionSubset(root, graph(packageRecord("native@1.0.0", "sha512-other"))),
    ).toBe(false);
    expect(
      verifyRuntimeResolutionSubset(root, graph(packageRecord("native@1.0.1", "sha512-a"))),
    ).toBe(false);
    expect(verifyRuntimeResolutionSubset(root, manager)).toBe(false);
    expect(verifyRuntimeResolutionSubset(root, graph(""))).toBe(false);
  });
});
