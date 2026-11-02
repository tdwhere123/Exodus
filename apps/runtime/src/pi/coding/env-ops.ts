/**
 * Adapt ExecutionEnv to WorkspaceFsOps so search tools inherit path gates.
 * cwd ≠ sandbox: callers pass already-gated absolute paths from env resolution.
 */
import type { Context } from "@earendil-works/chord";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import type { DirEntry, WorkspaceFsOps } from "@exodus/workspace-search";

export function workspaceOpsFromEnv(env: ExecutionEnv, context: Context): WorkspaceFsOps {
  return {
    async exists(absolutePath) {
      const info = await env.fileInfo(absolutePath, context);
      return info.ok;
    },
    async isDirectory(absolutePath) {
      const info = await env.fileInfo(absolutePath, context);
      return info.ok && info.value.kind === "directory";
    },
    async listDir(absolutePath) {
      const listed = await env.listDir(absolutePath, context);
      if (!listed.ok) throw listed.error;
      const out: DirEntry[] = listed.value.map((e) => {
        let kind: DirEntry["kind"] = "other";
        if (e.kind === "directory") kind = "directory";
        else if (e.kind === "file") kind = "file";
        return { name: e.name, kind };
      });
      return out;
    },
    async readText(absolutePath) {
      const text = await env.readTextFile(absolutePath, context);
      if (!text.ok) throw text.error;
      return text.value;
    },
  };
}
