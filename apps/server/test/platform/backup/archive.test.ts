// @effect-diagnostics nodeBuiltinImport:off -- this test provides temporary local archive fixtures.
import * as NodeFSP from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { readArchive, writeArchive } from "../../../src/platform/sqlite/backup/archive.ts";

it("writes a new export but leaves an existing destination untouched", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOs.tmpdir(), "exodus-archive-"));
  try {
    const sourcePath = NodePath.join(dir, "source.txt");
    const outputPath = NodePath.join(dir, "export.tar.gz");
    await NodeFSP.writeFile(sourcePath, "first contents");
    const members = [{ archivePath: "source.txt", sourcePath }];
    await writeArchive(outputPath, members);
    const initialArchive = await NodeFSP.readFile(outputPath);

    await NodeFSP.writeFile(sourcePath, "new contents");
    await expect(writeArchive(outputPath, members)).rejects.toMatchObject({ code: "EEXIST" });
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
