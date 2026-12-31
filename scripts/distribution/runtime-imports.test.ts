import { describe, expect, it } from "vite-plus/test";
import { createRuntimeImporterManifests } from "./runtime-imports.ts";

describe("runtime importer manifests", () => {
  it("uses only selected external roots, preserves native package specs and catalog references", () => {
    const actual = createRuntimeImporterManifests(
      { "node-pty": "^1.1.0", "ffi-rs": "1.2.3", effect: "catalog:" },
      { "ffi-rs": "1.2.3", "electron-webauthn": "catalog:", react: "catalog:" },
      "pnpm@12.14.0",
    );
    expect(actual.map(({ kind, manifest }) => [kind, manifest.dependencies])).toEqual([
      ["server", { "ffi-rs": "1.2.3", "node-pty": "^1.1.0" }],
      ["desktop", { "electron-webauthn": "catalog:", "ffi-rs": "1.2.3" }],
      ["merged", { "electron-webauthn": "catalog:", "ffi-rs": "1.2.3", "node-pty": "^1.1.0" }],
    ]);
    expect(
      actual.every(
        ({ manifest }) => manifest.private && manifest.packageManager === "pnpm@12.14.0",
      ),
    ).toBe(true);
  });

  it("rejects conflicting shared dependency specifiers instead of silently overriding them", () => {
    expect(() =>
      createRuntimeImporterManifests({ "ffi-rs": "1.2.3" }, { "ffi-rs": "^1.2.3" }, "pnpm@12.14.0"),
    ).toThrow("Conflicting runtime dependency specifier: ffi-rs");
  });
});
