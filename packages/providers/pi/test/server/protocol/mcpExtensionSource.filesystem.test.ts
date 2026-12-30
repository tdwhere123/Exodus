// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import * as NodeVM from "node:vm";
import * as NodeURL from "node:url";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { PROTECTED_HOME_EXTENSION_SOURCE } from "../../../src/server/protocol/filesystem/protectedHomeExtensionSource.ts";

import { loadExtension, type ToolCallHook } from "./mcpExtension.testkit.ts";

// An affirmative Host response for this test's disposable project. Keep the
// local path checks active; this does not authorize any production operation.
const allowFixtureFilesystem = ({ action }: { action: string }) => {
  assert.equal(action, "filesystem");
  return Promise.resolve();
};

describe("protected Pi filesystem paths", () => {
  it("binds simultaneous file opens to the actual ordered inputs and rechecks before mutation", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-file-intent-"));
    try {
      const cwd = await NodeFSP.realpath(temp);
      const editPath = NodePath.join(cwd, "edit.txt");
      await NodeFSP.writeFile(editPath, "before");
      const requests: Array<{
        tool?: string;
        path?: string;
        file?: {
          phase: string;
          resourceId: string;
          toolCallId: string;
          inputSha256: string;
        };
      }> = [];
      const { handlers, nativeTools } = await loadExtension(
        {
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        },
        {
          cwd,
          mcp: true,
          context: () => new Response(null, { status: 204 }),
          resource: async (request) => {
            requests.push(request);
          },
        },
      );
      const hook = handlers.get("tool_call") as ToolCallHook;
      await Promise.all(
        [
          {
            toolName: "write",
            toolCallId: "create",
            input: { path: "write.txt", content: "first\n" },
            value: "first\n",
          },
          {
            toolName: "edit",
            toolCallId: "patch",
            input: { path: "edit.txt", edits: [{ oldText: "before", newText: "after" }] },
            value: [["before", "after"]],
          },
        ].map(async ({ toolName, toolCallId, input, value }) => {
          expect(
            await hook({ toolName, toolCallId, input }, { cwd, ui: { confirm: async () => true } }),
          ).toBeUndefined();
          await nativeTools.get(toolName)!(toolCallId, input);
          const events = requests.filter((row) => row.tool === toolName);
          expect(events.map((row) => row.file?.phase)).toEqual(["preview", "open", "verify"]);
          for (const event of events) {
            expect(event.path).toBe(NodePath.join(cwd, input.path));
            expect(event.file?.toolCallId).toBe(toolCallId);
            expect(event.file?.inputSha256).toBe(
              NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex"),
            );
          }
          expect(events[1]?.file?.resourceId).toBe(events[2]?.file?.resourceId);
        }),
      );
      expect(await NodeFSP.readFile(editPath, "utf8")).toBe("after");
      expect(await NodeFSP.readFile(NodePath.join(cwd, "write.txt"), "utf8")).toBe("first\n");
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "rechecks actual native write targets after hook approval and retains read access when locked",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-location-lock-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const cwd = NodePath.join(root, "workspace");
        const locked = NodePath.join(cwd, "locked");
        const outside = NodePath.join(cwd, "outside");
        await NodeFSP.mkdir(locked, { recursive: true });
        await NodeFSP.mkdir(outside);
        await NodeFSP.writeFile(NodePath.join(outside, "note"), "original");
        const alias = NodePath.join(cwd, "alias");
        await NodeFSP.symlink(locked, alias);
        let activeLock = false;
        const { handlers, nativeTools } = await loadExtension(
          {
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
          },
          {
            cwd,
            mcp: true,
            context: () => new Response(null, { status: 204 }),
            resource: async ({ action, tool, path }) => {
              if (!activeLock || (action === "filesystem" && tool === "read")) return;
              if (
                action !== "filesystem" ||
                (tool !== "write" && tool !== "edit") ||
                !path ||
                !(path === locked || path.startsWith(locked + NodePath.sep))
              ) {
                throw new Error("Location lock denied the effect.");
              }
            },
          },
        );
        const write = nativeTools.get("write")!;
        const hook = handlers.get("tool_call") as ToolCallHook;
        const admit = async (toolName: string, toolCallId: string, input: object) => {
          expect(
            await hook({ toolName, toolCallId, input }, { cwd, ui: { confirm: async () => true } }),
          ).toBeUndefined();
          return input;
        };
        await write(
          "unlocked",
          await admit("write", "unlocked", { path: "outside/unlocked", content: "allowed" }),
        );
        const mkdirInput = await admit("write", "mkdir-denied", {
          path: "outside/new-directory/note",
          content: "blocked",
        });
        const editInput = await admit("edit", "edit-denied", {
          path: "outside/note",
          edits: [{ oldText: "original", newText: "overwritten" }],
        });
        activeLock = true;
        await write(
          "inside",
          await admit("write", "inside", { path: "locked/note", content: "scoped" }),
        );
        const input = { path: "alias/note", content: "overwritten" };
        expect(
          await hook(
            { toolName: "write", toolCallId: "test-write", input },
            {
              cwd,
              ui: { confirm: async () => true },
            },
          ),
        ).toBeUndefined();
        await NodeFSP.unlink(alias);
        await NodeFSP.symlink(outside, alias);
        await expect(write("test-write", input)).rejects.toThrow(/outside the current workspace/i);
        await expect(write("mkdir-denied", mkdirInput)).rejects.toThrow("Location lock denied");
        await expect(nativeTools.get("edit")!("edit-denied", editInput)).rejects.toThrow(
          "Location lock denied",
        );
        expect(await NodeFSP.readFile(NodePath.join(outside, "note"), "utf8")).toBe("original");
        expect(NodeFS.existsSync(NodePath.join(outside, "new-directory"))).toBe(false);
        expect(
          await nativeTools.get("read")!("read-outside", { path: "outside/note" }),
        ).toMatchObject({ content: [{ type: "text", text: "original" }] });
        expect(
          await hook(
            { toolName: "custom-tool", input: {} },
            {
              cwd,
              ui: { confirm: async () => true },
            },
          ),
        ).toMatchObject({ block: true });
        // Denial happens at reserve, before a bootstrap or command process can spawn.
        const command = await admit("bash", "locked-shell", {
          command: "touch outside/command-output",
        });
        await expect(nativeTools.get("bash")!("locked-shell", command)).rejects.toThrow(
          "Location lock denied",
        );
        expect(NodeFS.existsSync(NodePath.join(outside, "command-output"))).toBe(false);
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "blocks approval and native file operations after an alias is retargeted into protected home",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-tool-retarget-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const home = NodePath.join(root, "home");
        const cwd = NodePath.join(root, "workspace");
        const protectedDirectory = NodePath.join(home, ".t3");
        const benignDirectory = NodePath.join(cwd, "docs");
        await NodeFSP.mkdir(protectedDirectory, { recursive: true });
        await NodeFSP.mkdir(cwd);
        const protectedEntry = NodePath.join(protectedDirectory, "note");
        const envPath = NodePath.join(home, ".env");
        const benignEntry = NodePath.join(benignDirectory, "note");
        await NodeFSP.writeFile(protectedEntry, "decoy");
        await NodeFSP.writeFile(envPath, "decoy");

        const { handlers, nativeTools } = await loadExtension(
          {
            HOME: home,
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
          },
          {
            home,
            cwd,
            mcp: true,
            context: () => new Response(null, { status: 204 }),
            resource: allowFixtureFilesystem,
          },
        );
        const hook = handlers.get("tool_call") as ToolCallHook;
        const write = nativeTools.get("write")!;
        const read = nativeTools.get("read")!;
        const edit = nativeTools.get("edit")!;
        const safeWrite = { path: "docs/note", content: "original" };
        const safeEdit = {
          path: "docs/note",
          edits: [{ oldText: "original", newText: "edited" }],
        };
        const ctx = { cwd, ui: { confirm: async () => true } };
        expect(
          await hook({ toolName: "write", toolCallId: "safe-write", input: safeWrite }, ctx),
        ).toBeUndefined();
        await write("safe-write", safeWrite);
        expect(
          await hook({ toolName: "edit", toolCallId: "safe-edit", input: safeEdit }, ctx),
        ).toBeUndefined();
        await edit("safe-edit", safeEdit);
        await expect(write("safe-write", safeWrite)).rejects.toThrow("Missing project approval");
        expect(await read("safe-read", { path: "docs/note" })).toMatchObject({
          content: [{ type: "text", text: "edited" }],
        });

        for (const { safe, protectedPath, path } of [
          { safe: benignDirectory, protectedPath: protectedDirectory, path: "alias/note" },
          { safe: benignEntry, protectedPath: envPath, path: "alias" },
        ]) {
          const alias = NodePath.join(cwd, "alias");
          await NodeFSP.symlink(safe, alias);
          const input = { path, content: "overwritten" };
          let confirmed = false;
          expect(
            await hook(
              { toolName: "write", toolCallId: "test-write", input },
              {
                ui: {
                  confirm: async () => {
                    confirmed = true;
                    await NodeFSP.unlink(alias);
                    await NodeFSP.symlink(protectedPath, alias);
                    return true;
                  },
                },
              },
            ),
          ).toMatchObject({ block: true, reason: expect.stringContaining("Protected host paths") });
          expect(confirmed).toBe(true);
          await expect(read("blocked-read", { path })).rejects.toThrow("Protected host paths");
          await expect(write("test-write", input)).rejects.toThrow("Missing project approval");
          const blockedEdit = { path, edits: [{ oldText: "decoy", newText: "overwritten" }] };
          expect(
            await hook({ toolName: "edit", toolCallId: "blocked-edit", input: blockedEdit }, ctx),
          ).toMatchObject({ block: true, reason: expect.stringContaining("Protected host paths") });
          await expect(edit("blocked-edit", blockedEdit)).rejects.toThrow(
            "Missing project approval",
          );
          await NodeFSP.unlink(alias);
        }
        expect(await NodeFSP.readFile(protectedEntry, "utf8")).toBe("decoy");
        expect(await NodeFSP.readFile(envPath, "utf8")).toBe("decoy");
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "guards native tool paths and builds Bash masks against the isolated home filesystem",
    async () => {
      const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-protected-home-"));
      try {
        const root = await NodeFSP.realpath(temporary);
        const home = NodePath.join(root, "home");
        const homeAlias = NodePath.join(root, "home-alias");
        const cwd = NodePath.join(home, "workspace");
        await NodeFSP.mkdir(cwd, { recursive: true });
        await NodeFSP.symlink(home, homeAlias);
        const envTarget = NodePath.join(root, "env-target");
        await NodeFSP.writeFile(envTarget, "fixture");
        await NodeFSP.symlink(envTarget, NodePath.join(home, ".env.local"));
        await NodeFSP.writeFile(NodePath.join(home, ".env"), "fixture");
        await NodeFSP.writeFile(NodePath.join(cwd, ".env"), "workspace");

        const dirs = [".t3", ".pi", ".codex", ".claude"];
        for (const [index, name] of dirs.entries()) {
          const target = NodePath.join(home, name);
          await NodeFSP.mkdir(target);
          await NodeFSP.writeFile(NodePath.join(target, "sentinel"), "fixture");
          await NodeFSP.symlink(target, NodePath.join(cwd, "state-" + index));
        }
        await NodeFSP.symlink(NodePath.join(homeAlias, ".env"), NodePath.join(cwd, "host-env"));
        await NodeFSP.symlink(NodePath.join(home, "missing"), NodePath.join(cwd, "unresolved"));

        const env = {
          HOME: homeAlias,
          [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
          [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
        };
        const { handlers } = await loadExtension(env, {
          home,
          cwd,
          mcp: true,
          context: () => new Response(null, { status: 204 }),
          resource: allowFixtureFilesystem,
        });
        const hook = handlers.get("tool_call") as ToolCallHook;
        const ctx = {
          ui: {
            confirm: async () => {
              throw new Error("Unexpected approval");
            },
          },
        };
        for (const [index, name] of dirs.entries()) {
          for (const toolName of ["read", "write", "edit", "grep", "find", "ls"]) {
            const suffix = ["find", "ls"].includes(toolName) ? "" : "/sentinel";
            for (const path of ["~/" + name + suffix, "state-" + index + suffix]) {
              expect(await hook({ toolName, input: { path } }, ctx)).toMatchObject({ block: true });
            }
          }
          for (const toolName of ["grep", "find", "ls"]) {
            expect(
              await hook({ toolName, input: {} }, { ...ctx, cwd: NodePath.join(home, name) }),
            ).toMatchObject({ block: true });
          }
        }
        for (const toolName of ["read", "write", "edit", "grep", "find", "ls"]) {
          for (const path of ["~/.env", "~/.env.local", "host-env", envTarget]) {
            expect(await hook({ toolName, input: { path } }, ctx)).toMatchObject({
              block: true,
            });
          }
        }
        const hostEnvUrl = NodeURL.pathToFileURL(NodePath.join(home, ".env")).href;
        expect(
          await hook({ toolName: "read", input: { file_path: hostEnvUrl } }, ctx),
        ).toMatchObject({
          block: true,
        });
        for (const path of ["state-0/nested/new", "unresolved/new"]) {
          expect(await hook({ toolName: "write", input: { path } }, ctx)).toMatchObject({
            block: true,
          });
        }
        expect(
          await hook(
            { toolName: "write", toolCallId: "create", input: { path: "new/normal" } },
            ctx,
          ),
        ).toBeUndefined();
        expect(await hook({ toolName: "read", input: { path: ".env" } }, ctx)).toBeUndefined();
        expect(await hook({ toolName: "grep", input: {} }, ctx)).toBeUndefined();

        const maskArgs = NodeVM.runInNewContext(
          NodeModule.stripTypeScriptTypes(PROTECTED_HOME_EXTENSION_SOURCE) +
            "\nbuildProtectedHomeMaskArgs()",
          {
            process: { env, platform: HostProcess.Platform.defaultValue() },
            NodeFS,
            NodeOS: { homedir: () => home },
            NodePath,
          },
        ) as string[];
        expect(maskArgs).toEqual([
          ...dirs.flatMap((name) => ["--perms", "0000", "--tmpfs", NodePath.join(home, name)]),
          ...[NodePath.join(home, ".env"), envTarget].flatMap((path) => [
            "--ro-bind",
            "/dev/null",
            path,
          ]),
        ]);
        expect(await NodeFSP.readFile(NodePath.join(home, ".env"), "utf8")).toBe("fixture");
        expect(await NodeFSP.readFile(NodePath.join(cwd, ".env"), "utf8")).toBe("workspace");
      } finally {
        await NodeFSP.rm(temporary, { recursive: true, force: true });
      }
    },
  );
});

it("waits for the host and resumes only the original cross-project write", async () => {
  const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "project-resume-"));
  try {
    const cwd = NodePath.join(temp, "a");
    const other = NodePath.join(temp, "b");
    await NodeFSP.mkdir(cwd);
    await NodeFSP.mkdir(other);
    const target = NodePath.join(other, "note.txt");
    const operations: string[] = [];
    let previews = 0;
    const { handlers, nativeTools } = await loadExtension(
      { [EXODUS_PI_REQUIRE_GUARD_ENV]: "1", [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required" },
      {
        cwd,
        mcp: true,
        context: () => new Response(null, { status: 204 }),
        projectAccess: async (op) => {
          if (op.tool === "ls") return { status: 200, root: other };
          operations.push(op.id);
          expect(NodeFS.existsSync(target)).toBe(false);
          if (!op.requestId) return { status: 202, requestId: "request" };
          expect(op.requestId).toBe("request");
          return { status: 200, root: other };
        },
        resource: async (event) => {
          if ((event as { file?: { phase: string } }).file?.phase === "preview") previews++;
          expect(event.path).toBe(event.tool === "ls" ? other : target);
          return { status: 200 };
        },
      },
    );
    const input = { path: target, content: "approved once" };
    const hook = handlers.get("tool_call") as ToolCallHook;
    expect(
      await hook(
        { toolName: "write", toolCallId: "write-b", input },
        { cwd, ui: { confirm: async () => false } },
      ),
    ).toBeUndefined();
    expect(operations).toHaveLength(2);
    expect(new Set(operations).size).toBe(1);
    expect(previews).toBe(1);
    expect(NodeFS.existsSync(target)).toBe(false);
    const execute = nativeTools.get("write")!;
    await execute("write-b", input);
    expect(await NodeFSP.readFile(target, "utf8")).toBe("approved once");
    const list = { path: other };
    expect(
      await hook(
        { toolName: "ls", toolCallId: "list-b", input: list },
        { cwd, ui: { confirm: async () => false } },
      ),
    ).toBeUndefined();
    expect(JSON.stringify(await nativeTools.get("ls")!("list-b", list))).toContain("note.txt");
    await expect(execute("write-b", { ...input, content: "replay" })).rejects.toThrow();
    expect(await NodeFSP.readFile(target, "utf8")).toBe("approved once");
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }
});
