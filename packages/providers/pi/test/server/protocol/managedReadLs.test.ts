// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  EXODUS_PI_MCP_EXTENSION_PATH_ENV,
  EXODUS_PI_REQUIRE_GUARD_ENV,
  EXODUS_PI_RUNTIME_MODE_ENV,
  EXODUS_PI_TOOL_CEILING_ENV,
} from "../../../src/server/protocol/mcpExtensionSource.ts";
import { loadExtension, startSession, type ToolCallHook } from "./mcpExtension.testkit.ts";

// These tests simulate process.platform === "win32" | "darwin" against isolated temp files
// on the current host. Native Windows and macOS filesystem semantics remain NOT_VERIFIED here.
describe("managed desktop read and ls filesystem boundary", () => {
  const managedReadTools = ["read", "ls"] as const;
  const blockedLocalTools = ["write", "edit", "bash"] as const;
  const requestProjectAccessShort = "exodus_request_project_access";
  const requestProjectAccessTool = `mcp__exodus__${requestProjectAccessShort}`;

  it.each(["win32", "darwin"] as const)(
    "reads and lists real workspace temp files on simulated %s while blocking directories on read, protected host paths, unapproved outside paths, and revoked permits",
    async (platform) => {
      const tempRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-read-ls-"));
      try {
        const root = await NodeFSP.realpath(tempRoot);
        const home = NodePath.join(root, "home");
        const protectedDir = NodePath.join(home, ".t3");
        const workspace = NodePath.join(root, "workspace");
        const subDir = NodePath.join(workspace, "sub");
        const outsideDir = NodePath.join(root, "outside");
        await NodeFSP.mkdir(protectedDir, { recursive: true });
        await NodeFSP.mkdir(subDir, { recursive: true });
        await NodeFSP.mkdir(outsideDir, { recursive: true });
        const protectedSecret = NodePath.join(protectedDir, "secret.txt");
        const protectedEnv = NodePath.join(home, ".env");
        const readmeFile = NodePath.join(workspace, "readme.txt");
        const nestedFile = NodePath.join(subDir, "nested.txt");
        const outsideFile = NodePath.join(outsideDir, "outside.txt");
        await NodeFSP.writeFile(protectedSecret, "host-secret\n");
        await NodeFSP.writeFile(protectedEnv, "TOKEN=secret\n");
        await NodeFSP.writeFile(readmeFile, "managed read fixture\n");
        await NodeFSP.writeFile(nestedFile, "nested content\n");
        await NodeFSP.writeFile(outsideFile, "outside secret\n");

        let revoked = false;
        const resourceCalls: Array<{ action: string; tool?: string; path?: string }> = [];
        const projectAccessCalls: Array<{ tool: string; path: string }> = [];
        const session = await loadExtension(
          {
            HOME: home,
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
              ...managedReadTools,
              "tool_search",
              "mcp__exodus__exodus_history_search",
              requestProjectAccessTool,
            ]),
          },
          {
            platform,
            cwd: workspace,
            home,
            mcp: true,
            tools: ["exodus_history_search", requestProjectAccessShort],
            directTools: ["exodus_history_search", requestProjectAccessShort],
            context: () => new Response(null, { status: 204 }),
            projectAccess: async (op) => {
              projectAccessCalls.push({ tool: op.tool, path: op.path });
              return { status: 403, reason: "declined" };
            },
            resource: async (request) => {
              resourceCalls.push(request);
              if (revoked) throw new Error("Project access revoked");
              return { status: 200 };
            },
          },
        );
        session.active.push(...managedReadTools, ...blockedLocalTools);
        await startSession(session);

        assert.isFalse(session.nativeTools.has("bash"));
        assert.isTrue(session.nativeTools.has("read"));
        assert.isTrue(session.nativeTools.has("ls"));
        for (const blockedTool of blockedLocalTools) {
          assert.isFalse(session.nativeTools.has(blockedTool));
          assert.notInclude(session.active, blockedTool);
        }

        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const read = session.nativeTools.get("read")!;
        const ls = session.nativeTools.get("ls")!;
        const ctx = {
          cwd: workspace,
          ui: { confirm: async () => assert.fail("managed read/ls must not prompt here") },
        };

        expect(
          await hook(
            { toolName: "read", toolCallId: "read-1", input: { path: "readme.txt" } },
            ctx,
          ),
        ).toBeUndefined();
        expect(await read("read-1", { path: "readme.txt" })).toMatchObject({
          content: [{ type: "text", text: expect.stringContaining("managed read fixture") }],
        });

        expect(
          await hook({ toolName: "ls", toolCallId: "ls-1", input: { path: "." } }, ctx),
        ).toBeUndefined();
        const listing = JSON.stringify(await ls("ls-1", { path: "." }));
        assert.include(listing, "readme.txt");
        assert.include(listing, "sub");
        const file = await NodeFSP.realpath(readmeFile);
        const directory = await NodeFSP.realpath(workspace);
        expect(resourceCalls.map((call) => [call.action, call.tool, call.path])).toEqual([
          ...Array.from({ length: 3 }, () => ["filesystem", "read", file]),
          ...Array.from({ length: 3 }, () => ["filesystem", "ls", directory]),
        ]);

        // Reading a directory as a file must fail with an error rather than returning file content.
        await expect(read("read-dir", { path: "." })).rejects.toThrow();

        // Protected host paths must be blocked before project access requests can fire.
        for (const [toolName, target] of [
          ["read", "~/.t3/secret.txt"],
          ["read", "~/.env"],
          ["ls", "~/.t3"],
        ] as const) {
          expect(
            await hook({ toolName, toolCallId: `prot-${toolName}`, input: { path: target } }, ctx),
          ).toMatchObject({
            block: true,
            reason: expect.stringContaining("Protected host paths"),
          });
        }
        assert.deepEqual(projectAccessCalls, []);
        await expect(read("direct-protected-env", { path: protectedEnv })).rejects.toThrow(
          "Protected host paths",
        );
        await expect(ls("direct-protected-dir", { path: protectedDir })).rejects.toThrow(
          "Protected host paths",
        );

        // Outside-workspace paths stay denied when project access declines.
        expect(
          await hook(
            { toolName: "read", toolCallId: "outside-read", input: { path: outsideFile } },
            ctx,
          ),
        ).toMatchObject({ block: true });
        expect(
          await hook(
            { toolName: "ls", toolCallId: "outside-ls", input: { path: outsideDir } },
            ctx,
          ),
        ).toMatchObject({ block: true });
        assert.lengthOf(projectAccessCalls, 2);
        await expect(read("direct-outside-read", { path: outsideFile })).rejects.toThrow(
          "exodus_request_project_access",
        );
        await expect(ls("direct-outside-ls", { path: outsideDir })).rejects.toThrow(
          "exodus_request_project_access",
        );

        for (const [toolName, target] of [
          ["read", "readme.txt"],
          ["ls", "."],
        ] as const) {
          const input = { path: target };
          revoked = false;
          expect(await hook({ toolName, toolCallId: "queued", input }, ctx)).toBeUndefined();
          revoked = true;
          await expect(session.nativeTools.get(toolName)!("queued", input)).rejects.toThrow(
            "Project access revoked",
          );
        }
        // Revoking the filesystem guard also blocks new calls.
        revoked = true;
        expect(
          await hook(
            { toolName: "read", toolCallId: "revoked-read", input: { path: "readme.txt" } },
            ctx,
          ),
        ).toMatchObject({ block: true });
        expect(
          await hook({ toolName: "ls", toolCallId: "revoked-ls", input: { path: "." } }, ctx),
        ).toMatchObject({ block: true });
      } finally {
        await NodeFSP.rm(tempRoot, { recursive: true, force: true });
      }
    },
  );

  it.each(["win32", "darwin"] as const)(
    "supports host-approved cross-project read and ls on simulated %s, consumes single-call permits, and rejects mismatched roots or missing call IDs",
    async (platform) => {
      const tempRoot = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "exodus-cross-project-read-ls-"),
      );
      try {
        const root = await NodeFSP.realpath(tempRoot);
        const home = NodePath.join(root, "home");
        const workspace = NodePath.join(root, "workspace");
        const approvedDir = NodePath.join(root, "approved-project");
        const unrelatedDir = NodePath.join(root, "unrelated-project");
        await NodeFSP.mkdir(home, { recursive: true });
        await NodeFSP.mkdir(workspace, { recursive: true });
        await NodeFSP.mkdir(approvedDir, { recursive: true });
        await NodeFSP.mkdir(unrelatedDir, { recursive: true });
        const approvedFile = NodePath.join(approvedDir, "report.txt");
        const unrelatedFile = NodePath.join(unrelatedDir, "private.txt");
        await NodeFSP.writeFile(approvedFile, "approved project content\n");
        await NodeFSP.writeFile(unrelatedFile, "must not leak\n");

        const readRequestOps: Array<{ id: string; requestId?: string }> = [];
        const verifiedPaths: Array<{ tool?: string; path?: string }> = [];
        let revoked = false;
        const session = await loadExtension(
          {
            HOME: home,
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "approval-required",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify([
              "read",
              "ls",
              "grep",
              "find",
              requestProjectAccessTool,
            ]),
          },
          {
            platform,
            cwd: workspace,
            home,
            mcp: true,
            tools: [requestProjectAccessShort],
            directTools: [requestProjectAccessShort],
            context: () => new Response(null, { status: 204 }),
            searchExecute: async () => assert.fail("A revoked search must not start"),
            projectAccess: async (op) => {
              if (op.path === approvedFile && op.tool === "read") {
                readRequestOps.push({
                  id: op.id,
                  ...(op.requestId === undefined ? {} : { requestId: op.requestId }),
                });
                if (!op.requestId) return { status: 202, requestId: "req-read" };
                return { status: 200, root: approvedDir };
              }
              if (op.path === approvedDir && op.tool === "ls") {
                return { status: 200, root: approvedDir };
              }
              // Return an unrelated root to verify the extension rejects roots not containing path.
              return { status: 200, root: approvedDir };
            },
            resource: async (request) => {
              assert.equal(request.action, "filesystem");
              if (revoked) throw new Error("Project grant revoked");
              verifiedPaths.push({
                ...(request.tool === undefined ? {} : { tool: request.tool }),
                ...(request.path === undefined ? {} : { path: request.path }),
              });
              return { status: 200 };
            },
          },
        );
        session.active.push("read", "ls", "grep", "find", requestProjectAccessTool);
        await startSession(session);

        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const read = session.nativeTools.get("read")!;
        const ls = session.nativeTools.get("ls")!;
        const ctx = {
          cwd: workspace,
          ui: { confirm: async () => assert.fail("project-access read/ls must not prompt UI") },
        };

        // Missing toolCallId cannot bind a single-use project permit.
        expect(await hook({ toolName: "read", input: { path: approvedFile } }, ctx)).toMatchObject({
          block: true,
        });

        // Pending 202 -> approved 200 grants one-shot cross-project read.
        expect(
          await hook(
            { toolName: "read", toolCallId: "cross-read-1", input: { path: approvedFile } },
            ctx,
          ),
        ).toBeUndefined();
        assert.lengthOf(readRequestOps, 2);
        assert.equal(readRequestOps[0]?.id, readRequestOps[1]?.id);
        assert.equal(readRequestOps[1]?.requestId, "req-read");
        expect(await read("cross-read-1", { path: approvedFile })).toMatchObject({
          content: [{ type: "text", text: expect.stringContaining("approved project content") }],
        });
        // Single-use permit is consumed on execution; replaying the same call ID must fail.
        await expect(read("cross-read-1", { path: approvedFile })).rejects.toThrow(
          "exodus_request_project_access",
        );

        // Approved cross-project ls succeeds once and cannot be replayed.
        expect(
          await hook(
            { toolName: "ls", toolCallId: "cross-ls-1", input: { path: approvedDir } },
            ctx,
          ),
        ).toBeUndefined();
        assert.include(JSON.stringify(await ls("cross-ls-1", { path: approvedDir })), "report.txt");
        await expect(ls("cross-ls-1", { path: approvedDir })).rejects.toThrow(
          "exodus_request_project_access",
        );

        expect(verifiedPaths).toEqual([
          ...Array.from({ length: 3 }, () => ({ tool: "read", path: approvedFile })),
          ...Array.from({ length: 3 }, () => ({ tool: "ls", path: approvedDir })),
        ]);
        for (const toolName of ["read", "ls", "grep", "find"]) {
          const toolCallId = "revoked-" + toolName;
          const input = {
            path: toolName === "read" ? approvedFile : approvedDir,
            pattern: "report",
          };
          expect(await hook({ toolName, toolCallId, input }, ctx)).toBeUndefined();
          const execute = session.nativeTools.get(toolName)!;
          revoked = true;
          await expect(execute(toolCallId, input)).rejects.toThrow("Project grant revoked");
          revoked = false;
          await expect(execute(toolCallId, input)).rejects.toThrow("exodus_request_project_access");
        }

        // A session change can remove a tool between the approval hook and execution.
        const pending = { toolName: "ls", toolCallId: "inactive-ls", input: { path: approvedDir } };
        expect(await hook(pending, ctx)).toBeUndefined();
        session.active.splice(session.active.indexOf("ls"), 1);
        await expect(ls(pending.toolCallId, pending.input)).rejects.toThrow("Native");
        session.active.push("ls");
        await expect(ls(pending.toolCallId, pending.input)).rejects.toThrow(
          "exodus_request_project_access",
        );

        // Mismatched root approval does not authorize reading another directory.
        expect(
          await hook(
            { toolName: "read", toolCallId: "mismatched-root", input: { path: unrelatedFile } },
            ctx,
          ),
        ).toMatchObject({ block: true });
        await expect(read("mismatched-root", { path: unrelatedFile })).rejects.toThrow(
          "exodus_request_project_access",
        );
      } finally {
        await NodeFSP.rm(tempRoot, { recursive: true, force: true });
      }
    },
  );

  it.each(["win32", "darwin"] as const)(
    "blocks spoofed or unverified tool provenance for read and ls against real temp files on simulated %s",
    async (platform) => {
      const tempRoot = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "exodus-read-ls-provenance-"),
      );
      try {
        const root = await NodeFSP.realpath(tempRoot);
        const home = NodePath.join(root, "home");
        const workspace = NodePath.join(root, "workspace");
        await NodeFSP.mkdir(home, { recursive: true });
        await NodeFSP.mkdir(workspace, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(workspace, "readme.txt"), "do not leak on spoof\n");

        const cases: ReadonlyArray<{
          readonly env: NodeJS.ProcessEnv;
          readonly installedPath?: string;
        }> = [
          {
            env: {
              HOME: home,
              [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
              [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
              [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
              [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls"]),
            },
            installedPath: "/fixture/spoofed.ts",
          },
          {
            env: {
              HOME: home,
              [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
              [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
              [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls"]),
            },
          },
        ];

        for (const testCase of cases) {
          const session = await loadExtension(testCase.env, {
            platform,
            cwd: workspace,
            home,
            mcp: true,
            tools: [],
            directTools: [],
            context: () => new Response(null, { status: 204 }),
            ...(testCase.installedPath === undefined
              ? {}
              : { installedPath: testCase.installedPath }),
          });
          session.active.push("read", "ls");
          await startSession(session);

          assert.deepEqual(session.active, []);
          const hook = session.handlers.get("tool_call") as ToolCallHook;
          const ctx = {
            cwd: workspace,
            ui: { confirm: async () => assert.fail("untrusted tools must be rejected") },
          };
          expect(
            await hook(
              { toolName: "read", toolCallId: "spoof-read", input: { path: "readme.txt" } },
              ctx,
            ),
          ).toMatchObject({ block: true });
          expect(
            await hook({ toolName: "ls", toolCallId: "spoof-ls", input: { path: "." } }, ctx),
          ).toMatchObject({ block: true });

          const read = session.nativeTools.get("read");
          if (read !== undefined) {
            await expect(read("spoof-read", { path: "readme.txt" })).rejects.toThrow();
          }
          const ls = session.nativeTools.get("ls");
          if (ls !== undefined) {
            await expect(ls("spoof-ls", { path: "." })).rejects.toThrow();
          }
        }
      } finally {
        await NodeFSP.rm(tempRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() === "win32").each(["win32", "darwin"] as const)(
    "blocks symlink escapes into outside and protected host directories on simulated %s",
    async (platform) => {
      const tempRoot = await NodeFSP.mkdtemp(
        NodePath.join(NodeOS.tmpdir(), "exodus-read-ls-symlink-"),
      );
      try {
        const root = await NodeFSP.realpath(tempRoot);
        const home = NodePath.join(root, "home");
        const protectedDir = NodePath.join(home, ".t3");
        const workspace = NodePath.join(root, "workspace");
        const outsideDir = NodePath.join(root, "outside");
        await NodeFSP.mkdir(protectedDir, { recursive: true });
        await NodeFSP.mkdir(workspace, { recursive: true });
        await NodeFSP.mkdir(outsideDir, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(protectedDir, "secret.txt"), "protected-secret\n");
        await NodeFSP.writeFile(NodePath.join(home, ".env"), "ENV_SECRET=1\n");
        await NodeFSP.writeFile(NodePath.join(outsideDir, "outside.txt"), "outside-secret\n");

        await NodeFSP.symlink(
          NodePath.join(outsideDir, "outside.txt"),
          NodePath.join(workspace, "escape-file"),
        );
        await NodeFSP.symlink(outsideDir, NodePath.join(workspace, "escape-dir"));
        await NodeFSP.symlink(
          NodePath.join(protectedDir, "secret.txt"),
          NodePath.join(workspace, "protected-file"),
        );
        await NodeFSP.symlink(
          NodePath.join(home, ".env"),
          NodePath.join(workspace, "protected-env"),
        );
        await NodeFSP.symlink(protectedDir, NodePath.join(workspace, "protected-dir"));

        const session = await loadExtension(
          {
            HOME: home,
            [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
            [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
            [EXODUS_PI_RUNTIME_MODE_ENV]: "full-access",
            [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(["read", "ls"]),
          },
          {
            platform,
            cwd: workspace,
            home,
            mcp: true,
            tools: [],
            directTools: [],
            context: () => new Response(null, { status: 204 }),
            projectAccess: async () => ({ status: 403, reason: "declined" }),
            resource: async () => ({ status: 200 }),
          },
        );
        session.active.push("read", "ls");
        await startSession(session);

        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const read = session.nativeTools.get("read")!;
        const ls = session.nativeTools.get("ls")!;
        const ctx = {
          cwd: workspace,
          ui: { confirm: async () => assert.fail("symlink escapes must be rejected") },
        };

        for (const path of ["escape-file", "protected-file", "protected-env"]) {
          expect(
            await hook({ toolName: "read", toolCallId: `read-${path}`, input: { path } }, ctx),
          ).toMatchObject({ block: true });
          await expect(read(`direct-read-${path}`, { path })).rejects.toThrow();
        }
        for (const path of ["escape-dir", "protected-dir"]) {
          expect(
            await hook({ toolName: "ls", toolCallId: `ls-${path}`, input: { path } }, ctx),
          ).toMatchObject({ block: true });
          await expect(ls(`direct-ls-${path}`, { path })).rejects.toThrow();
        }
      } finally {
        await NodeFSP.rm(tempRoot, { recursive: true, force: true });
      }
    },
  );
});
