// @effect-diagnostics nodeBuiltinImport:off -- exercise the Pi extension against isolated native directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { SpawnExecutableResolution } from "@exodus/shared/shell";
import { vi } from "vite-plus/test";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

const searchTools = ["grep", "find"] as const;
const requestTool = "exodus_request_project_access";
const requestName = "mcp__exodus__" + requestTool;
const note = "路线 笔记.txt";
const searchArgs = (tool: string, path: string) => ({
  path,
  pattern: tool === "grep" ? "cedar" : "*.txt",
});

async function fixture(
  platform: "darwin" | "win32",
  root: string,
  options: {
    spoof?: boolean;
    isRevoked?: () => boolean;
    searchExecute?: (id: string, params: object, signal?: AbortSignal) => Promise<unknown>;
  } = {},
) {
  vi.stubEnv("PI_OFFLINE", "1");
  vi.stubEnv("PI_CODING_AGENT_DIR", NodePath.join(root, "agent"));
  vi.stubEnv("RIPGREP_CONFIG_PATH", undefined);
  const home = NodePath.join(root, "home");
  const cwd = NodePath.join(root, "main");
  const approved = NodePath.join(root, "项目 B");
  const other = NodePath.join(root, "other");
  const protectedDir = NodePath.join(home, ".t3");
  for (const directory of [cwd, approved, other, protectedDir]) {
    await NodeFSP.mkdir(directory, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(directory, note),
      [cwd, approved].includes(directory) ? "cedar bridge" : "cedar private",
    );
  }
  const access: string[] = [];
  const resources: Array<{ tool?: string; path?: string }> = [];
  const session = await loadExtension(
    {
      HOME: home,
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
      [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([...searchTools, requestName]),
    },
    {
      platform,
      cwd,
      home,
      mcp: true,
      installedPath: options.spoof ? "/fixture/untrusted.ts" : "/fixture/bridge.ts",
      ...(options.searchExecute && { searchExecute: options.searchExecute }),
      tools: [requestTool],
      directTools: [requestTool],
      context: () => new Response(null, { status: 204 }),
      projectAccess: async (op) => {
        access.push(op.path);
        return op.path === approved
          ? { status: 200, root: approved }
          : { status: 403, reason: "declined" };
      },
      resource: async (req) => {
        resources.push(req);
        if (options.isRevoked?.()) throw new Error("Project access revoked");
        return { status: 200 };
      },
    },
  );
  session.active.push(...searchTools, requestName);
  await startSession(session);
  const hook = session.handlers.get("tool_call") as ToolCallHook;
  const admit = (toolName: string, toolCallId: string, path: string) =>
    hook(
      { toolName, toolCallId, input: searchArgs(toolName, path) },
      {
        cwd,
        ui: { confirm: async () => assert.fail("Search must not request a second confirmation") },
      },
    );
  return { session, cwd, approved, other, protectedDir, access, resources, admit };
}

// Pi's tool definitions run in the test process. Its platform is real, only the extension's
// desktop branch is simulated. Restrict dependency lookup to the test runtime and system bin.
describe.each(["win32", "darwin"] as const)("managed search on simulated %s", (platform) => {
  it.each(searchTools)(
    "drops local %s results after revocation without requesting access",
    async (tool) => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-search-revoke-"));
      try {
        let revoked = false;
        const started: string[] = [];
        const { session, admit, cwd, access } = await fixture(
          platform,
          await NodeFSP.realpath(temp),
          {
            isRevoked: () => revoked,
            searchExecute: async (id) => {
              started.push(id);
              revoked = true;
              const text = tool === "grep" ? note + ":1: cedar bridge" : note;
              return { content: [{ type: "text", text }] };
            },
          },
        );
        const execute = session.nativeTools.get(tool)!;
        for (const id of ["queued", "running"]) {
          revoked = false;
          expect(await admit(tool, id, cwd)).toBeUndefined();
          revoked = id === "queued";
          await expect(execute(id, searchArgs(tool, cwd))).rejects.toThrow(
            "Project access revoked",
          );
        }
        expect(started).toEqual(["running"]);
        expect(access).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );

  it("blocks untrusted registration before admission and execution", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-search-source-"));
    try {
      const { session, admit, cwd, resources } = await fixture(platform, root, { spoof: true });
      for (const tool of searchTools) {
        expect(await admit(tool, "spoof", cwd)).toMatchObject({ block: true });
        const execute = session.nativeTools.get(tool);
        if (execute) await expect(execute("spoof", searchArgs(tool, cwd))).rejects.toThrow();
      }
      expect(resources).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it.each(searchTools)(
    "discards %s results on cancellation or replacement of the approved directory",
    async (tool) => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-search-change-"));
      try {
        const root = await NodeFSP.realpath(temp);
        const controller = new AbortController();
        const { session, admit, approved } = await fixture(platform, root, {
          async searchExecute(id, params, signal) {
            expect(params).toMatchObject({ path: approved });
            if (id === "cancel") {
              expect(signal).toBe(controller.signal);
              controller.abort();
            } else {
              await NodeFSP.rename(approved, NodePath.join(root, "original"));
              await NodeFSP.mkdir(approved);
              await NodeFSP.writeFile(NodePath.join(approved, note), "cedar private");
            }
            return {
              content: [
                { type: "text", text: tool === "grep" ? note + ":1: cedar private" : note },
              ],
            };
          },
        });
        const execute = session.nativeTools.get(tool)!;
        const args = searchArgs(tool, approved);
        expect(await admit(tool, "cancel", approved)).toBeUndefined();
        await expect(execute("cancel", args, controller.signal)).rejects.toThrow(/aborted/i);
        await expect(execute("cancel", args)).rejects.toThrow(/outside the current workspace/i);
        expect(await admit(tool, "replace", approved)).toBeUndefined();
        await expect(execute("replace", args)).rejects.toThrow(/could not verify/i);
        await expect(execute("replace", args)).rejects.toThrow(/outside the current workspace/i);
      } finally {
        vi.unstubAllEnvs();
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );

  it("binds searches to the admitted root and consumes external permits on use or deactivation", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-search-"));
    try {
      const root = await NodeFSP.realpath(temp);
      const host = HostProcess.Platform.defaultValue();
      const bin = NodePath.dirname(HostProcess.ExecutablePath.defaultValue());
      const path = host === "win32" ? bin : [bin, "/usr/bin", "/bin"].join(":");
      vi.stubEnv("PATH", path);
      const resolve = SpawnExecutableResolution.defaultValue();
      const installed = (name: string) => resolve(name, host, { PATH: path });
      const { session, admit, cwd, other, protectedDir, approved, resources, access } =
        await fixture(platform, root);
      const link = NodePath.join(cwd, "outside");
      await NodeFSP.symlink(other, link, host === "win32" ? "junction" : "dir");
      for (const tool of searchTools) {
        const execute = session.nativeTools.get(tool)!;
        const binary =
          tool === "grep"
            ? await installed("rg")
            : ((await installed("fd")) ?? (await installed("fdfind")));
        for (const target of [cwd, approved]) {
          const id = tool + target;
          expect(await admit(tool, id, target)).toBeUndefined();
          expect(resources.at(-1)).toMatchObject({ tool, path: target });
          const result = execute(id, searchArgs(tool, target));
          if (binary) {
            const output = JSON.stringify(await result);
            expect(output).toContain(note);
            expect(output).not.toContain("private");
            expect(output).not.toContain("outside/");
            if (tool === "grep") expect(output).toContain("cedar bridge");
          } else {
            await expect(result).rejects.toThrow(
              tool === "grep" ? /ripgrep .*not available/ : /fd .*not available/,
            );
          }
          if (target === approved)
            await expect(execute(id, searchArgs(tool, target))).rejects.toThrow(
              /outside the current workspace/i,
            );
        }
        const count = access.length;
        expect(await admit(tool, "protected", protectedDir)).toMatchObject({ block: true });
        expect(access).toHaveLength(count);
        expect(await admit(tool, "outside", other)).toMatchObject({ block: true });
        expect(await admit(tool, "link", link)).toMatchObject({ block: true });
        await expect(execute("link", searchArgs(tool, link))).rejects.toThrow();
        expect(await admit(tool, "paused", approved)).toBeUndefined();
        session.active.splice(session.active.indexOf(tool), 1);
        await expect(execute("paused", searchArgs(tool, approved))).rejects.toThrow();
        session.active.push(tool);
        await expect(execute("paused", searchArgs(tool, approved))).rejects.toThrow(
          /outside the current workspace/i,
        );
      }
      expect(await NodeFSP.readdir(root)).not.toContain("agent");
    } finally {
      vi.unstubAllEnvs();
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });
});
