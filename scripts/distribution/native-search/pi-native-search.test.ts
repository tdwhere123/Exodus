import * as NodeZlib from "node:zlib";
import { expect, it } from "@effect/vitest";
import JSZip from "jszip";
import { sha256, piNativeSearchTargets } from "@exodus/shared/piNativeSearchBundle";
import { extractPinnedSearchArchive } from "./pi-native-search.ts";
import pins from "../../../pins.json" with { type: "json" };

it("has exact matching archive pin coverage for every protected Host target", () => {
  for (const tool of ["rg", "fd"] as const) {
    expect(Object.keys(pins.pi.nativeSearch[tool].artifacts).sort()).toEqual(
      [...pins.pi.protectedHostTargets].sort(),
    );
    for (const artifact of Object.values(pins.pi.nativeSearch[tool].artifacts)) {
      expect(artifact.archiveSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(artifact.archive).not.toContain("latest");
    }
  }
  expect(piNativeSearchTargets("mac", "universal")).toEqual(["darwin-x64", "darwin-arm64"]);
  expect(piNativeSearchTargets("win", "arm64")).toEqual([]);
  expect(piNativeSearchTargets("linux", "arm64")).toEqual([]);
});

it("requires the official pinned digest and selects only the executable and notices", async () => {
  const zip = new JSZip();
  zip.file("fixture/rg.exe", "synthetic, not executable");
  zip.file("fixture/LICENSE-MIT", "notice");
  zip.file("fixture/README", "not included");
  const archive = await zip.generateAsync({ type: "uint8array" });
  const input = {
    archive,
    archiveName: "fixture.zip",
    binary: "rg.exe",
    archiveSha256: sha256(archive),
  };
  const result = await extractPinnedSearchArchive(input);
  expect(Buffer.from(result.bytes).toString()).toBe("synthetic, not executable");
  expect(result.notices).toEqual({ "LICENSE-MIT": "notice" });
  await expect(
    extractPinnedSearchArchive({ ...input, archiveSha256: "0".repeat(64) }),
  ).rejects.toThrow("SHA-256");
});

function tarFixture(type: number) {
  const chunks: Buffer[] = [];
  for (const [name, contents, entryType] of [
    ["fixture/fd", "synthetic", type],
    ["fixture/LICENSE-MIT", "notice", 48],
  ] as const) {
    const bytes = Buffer.from(contents);
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(bytes.length.toString(8).padStart(11, "0"), 124);
    header[156] = entryType;
    chunks.push(header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512));
  }
  return NodeZlib.gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)]));
}

it("reads fixed regular tar entries without materializing archive paths and rejects symbolic links", async () => {
  const input = (entryType: number) => {
    const archive = tarFixture(entryType);
    return { archive, archiveName: "fixture.tar.gz", binary: "fd", archiveSha256: sha256(archive) };
  };
  const result = await extractPinnedSearchArchive(input(48));
  expect(Buffer.from(result.bytes).toString()).toBe("synthetic");
  expect(result.notices).toEqual({ "LICENSE-MIT": "notice" });
  await expect(extractPinnedSearchArchive(input(50))).rejects.toThrow("not a regular file");
});
