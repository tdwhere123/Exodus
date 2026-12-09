import { describe, expect, it } from "vite-plus/test";

import { createSpecimenFileDisk } from "~/gallery/specimen/workbench/specimenFileDisk";

const location = { cwd: "/workspace/exodus", relativePath: "docs/notes.md" };
const initial = "第一版";

describe("specimen file revisions", () => {
  it("commits a matching revision and refuses a stale write even when the bytes match again", () => {
    const disk = createSpecimenFileDisk();
    const original = disk.read(location.relativePath, initial);
    expect(original.byteSize).toBe(new TextEncoder().encode(initial).length);
    const input = {
      ...location,
      contents: "local change",
      expectedDigest: original.digest,
      expectedMtimeNs: original.mtimeNs,
    };
    const saved = disk.write(input, initial);
    expect(disk.read(location.relativePath, initial)).toEqual(saved);
    expect(saved.digest).not.toBe(original.digest);

    const external = disk.replace(location.relativePath, initial);
    expect(external.digest).toBe(original.digest);
    expect(external.mtimeNs).not.toBe(original.mtimeNs);
    expect(() => disk.write(input, initial)).toThrowError(
      expect.objectContaining({ failure: "file_conflict" }),
    );
    expect(disk.read(location.relativePath, initial)).toEqual(external);
  });

  it("isolates paths and worktrees and rejects an absent-file expectation for an existing file", () => {
    const main = createSpecimenFileDisk();
    const otherCopy = createSpecimenFileDisk();
    main.replace(location.relativePath, "main notes");
    expect(otherCopy.read(location.relativePath, initial).contents).toBe(initial);
    expect(main.read("src/other.ts", "const ok = true;").contents).toBe("const ok = true;");
    expect(() =>
      main.write({ ...location, contents: "overwritten", expectedAbsent: true }, initial),
    ).toThrowError(expect.objectContaining({ failure: "file_conflict" }));
    expect(main.contents(location.relativePath)).toBe("main notes");
  });
});
