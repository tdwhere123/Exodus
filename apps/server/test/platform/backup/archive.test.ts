// @effect-diagnostics nodeBuiltinImport:off -- this test provides temporary local archive fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it } from "vite-plus/test";

import { readArchive, writeArchive } from "../../../src/platform/sqlite/backup/archive.ts";

it("writes a new export but leaves an existing destination untouched", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-archive-"));
  try {
    const sourcePath = NodePath.join(dir, "source.txt");
    const outputPath = NodePath.join(dir, "export.tar.gz");
    await NodeFSP.writeFile(sourcePath, "first contents");
    const members = [{ archivePath: "source.txt", sourcePath }];
    const createdAtMs = 1_700_000_000_123;
    await writeArchive(outputPath, members, createdAtMs);
    const initialArchive = await NodeFSP.readFile(outputPath);
    expect(
      Number.parseInt(NodeZlib.gunzipSync(initialArchive).subarray(136, 147).toString("ascii"), 8),
    ).toBe(1_700_000_000);

    await NodeFSP.writeFile(sourcePath, "new contents");
    await expect(writeArchive(outputPath, members, createdAtMs)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await NodeFSP.readFile(outputPath)).toEqual(initialArchive);

    const entries: Array<{ path: string; text: string }> = [];
    await readArchive(outputPath, async (entry) => {
      const chunks: Buffer[] = [];
      for await (const chunk of entry.read()) chunks.push(chunk);
      entries.push({ path: entry.path, text: Buffer.concat(chunks).toString("utf8") });
    });
    expect(entries).toEqual([{ path: "source.txt", text: "first contents" }]);
  } finally {
    await NodeFSP.rm(dir, { force: true, recursive: true });
  }
});

it("rejects source stream errors without triggering uncaughtException", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-archive-err-"));
  const uncaught: Array<unknown> = [];
  const onUncaught = (error: unknown) => {
    uncaught.push(error);
  };
  process.on("uncaughtException", onUncaught);
  try {
    // Missing archive path (ENOENT on source stream open)
    await expect(
      readArchive(NodePath.join(dir, "missing.tar.gz"), async () => {}),
    ).rejects.toThrow();

    // Directory path (EISDIR on source stream read)
    await expect(readArchive(dir, async () => {})).rejects.toThrow();

    // Truncated gzip archive (ArchiveError / zlib error with clean stream teardown)
    const truncated = NodePath.join(dir, "truncated.tar.gz");
    await NodeFSP.writeFile(truncated, NodeZlib.gzipSync(Buffer.alloc(100)));
    await expect(readArchive(truncated, async () => {})).rejects.toThrow(/archive ended early/i);

    expect(uncaught).toEqual([]);
  } finally {
    process.off("uncaughtException", onUncaught);
    await NodeFSP.rm(dir, { force: true, recursive: true });
  }
});
