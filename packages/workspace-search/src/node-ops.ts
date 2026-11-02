import { readdir, readFile, stat } from "node:fs/promises";
import type { DirEntry, WorkspaceFsOps } from "./types.js";

/** Local Node filesystem ops for offline contract tests and eval (not a production sandbox). */
export function createNodeFsOps(): WorkspaceFsOps {
  return {
    async exists(absolutePath) {
      try {
        await stat(absolutePath);
        return true;
      } catch {
        return false;
      }
    },
    async isDirectory(absolutePath) {
      try {
        const st = await stat(absolutePath);
        return st.isDirectory();
      } catch {
        return false;
      }
    },
    async listDir(absolutePath) {
      const names = await readdir(absolutePath);
      const out: DirEntry[] = [];
      for (const name of names) {
        try {
          const st = await stat(`${absolutePath}/${name}`);
          out.push({
            name,
            kind: st.isDirectory() ? "directory" : st.isFile() ? "file" : "other",
          });
        } catch {
          out.push({ name, kind: "other" });
        }
      }
      return out;
    },
    async readText(absolutePath) {
      return readFile(absolutePath, "utf8");
    },
  };
}
