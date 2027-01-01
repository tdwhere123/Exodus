// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeFS from "node:fs";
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

type ResourceEvent = {
  action: string;
  tool?: string;
  path?: string;
  file?: { phase: string; toolCallId: string; resourceId: string; inputSha256: string };
};

const REQUEST_ACCESS = "exodus_request_project_access";

async function openSession(opts: {
  platform: "win32" | "darwin";
  home: string;
  cwd: string;
  ceiling: ReadonlyArray<string>;
  mode?: "approval-required" | "auto-accept-edits" | "full-access";
  projectAccess: NonNullable<NonNullable<Parameters<typeof loadExtension>[1]>["projectAccess"]>;
  resource: NonNullable<NonNullable<Parameters<typeof loadExtension>[1]>["resource"]>;
  requestAccess?: boolean;
}) {
  const tools = opts.requestAccess ? [REQUEST_ACCESS] : [];
  const session = await loadExtension(
    {
      HOME: opts.home,
      [EXODUS_PI_REQUIRE_GUARD_ENV]: "1",
      [EXODUS_PI_MCP_EXTENSION_PATH_ENV]: "/fixture/bridge.ts",
      [EXODUS_PI_RUNTIME_MODE_ENV]: opts.mode ?? "approval-required",
      [EXODUS_PI_TOOL_CEILING_ENV]: JSON.stringify(opts.ceiling),
    },
    {
      platform: opts.platform,
      cwd: opts.cwd,
      home: opts.home,
      mcp: true,
      tools,
      directTools: tools,
      context: () => new Response(null, { status: 204 }),
      projectAccess: opts.projectAccess,
      resource: opts.resource,
    },
  );
  session.active.push("read", "ls", "write", "edit");
  await startSession(session);
  return session;
}

// Simulates process.platform === "win32" | "darwin" against isolated temp files on the host.
// Native Windows and macOS filesystem semantics remain NOT_VERIFIED here.
describe("managed desktop write and edit filesystem boundary", () => {
  it.each(["win32", "darwin"] as const)(
    "auto-accepts an authorized write only for the original file or missing entry on %s",
    async (platform) => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-file-change-"));
      try {
        const cwd = await NodeFSP.realpath(temp);
        let duringOpen: (() => Promise<void>) | undefined;
        const session = await openSession({
          platform,
          cwd,
          home: NodePath.join(cwd, "home"),
          mode: "auto-accept-edits",
          ceiling: ["write"],
          projectAccess: async () => ({ status: 200, root: cwd }),
          resource: async (request: ResourceEvent) => {
            if (request.file?.phase === "open") await duringOpen?.();
            return { status: 200 };
          },
        });
        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const write = session.nativeTools.get("write")!;
        const ctx = { cwd, ui: { confirm: async () => assert.fail("unexpected confirmation") } };
        for (const path of ["existing", "new"]) {
          const file = NodePath.join(cwd, path);
          if (path === "existing") await NodeFSP.writeFile(file, "original");
          const input = { path, content: "requested" };
          expect(await hook({ toolName: "write", toolCallId: path, input }, ctx)).toBeUndefined();
          if (path === "existing") await NodeFSP.rename(file, file + ".old");
          await NodeFSP.writeFile(file, "replacement");
          await expect(write(path, input)).rejects.toThrow("changed during approval");
          await expect(write(path, input)).rejects.toThrow("Missing project approval");
          expect(await NodeFSP.readFile(file, "utf8")).toBe("replacement");
        }
        const existing = NodePath.join(cwd, "existing");
        const input = { path: existing, content: "requested" };
        expect(await hook({ toolName: "write", toolCallId: "swap", input }, ctx)).toBeUndefined();
        duringOpen = async () => {
          await NodeFSP.rename(existing, existing + ".saved");
          await NodeFSP.writeFile(existing, "changed while authorizing");
        };
        await expect(write("swap", input)).rejects.toThrow(/changed|could not verify/i);
        expect(await NodeFSP.readFile(existing, "utf8")).toBe("changed while authorizing");
        duringOpen = undefined;
        for (const path of ["queued-existing", "queued-new"]) {
          const file = NodePath.join(cwd, path);
          if (path === "queued-existing") await NodeFSP.writeFile(file, "original");
          const args = { path, content: "requested" };
          expect(
            await hook({ toolName: "write", toolCallId: path, input: args }, ctx),
          ).toBeUndefined();
          const pending = write(path, args);
          // Change the entry after registerNative consumed its permit, before Pi's queued operation.
          if (path === "queued-existing") NodeFS.renameSync(file, file + ".saved");
          NodeFS.writeFileSync(file, "replacement");
          await expect(pending).rejects.toThrow("changed during approval");
          expect(await NodeFSP.readFile(file, "utf8")).toBe("replacement");
        }
      } finally {
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );

  it("keeps multi-link regular files unchanged at admission and final write verification", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-linked-files-"));
    try {
      const cwd = await NodeFSP.realpath(temp);
      const existing = NodePath.join(cwd, "note.txt");
      const alias = NodePath.join(cwd, "note-copy.txt");
      await NodeFSP.writeFile(existing, "original");
      let attachLink = false;
      const session = await openSession({
        platform: "darwin",
        cwd,
        home: NodePath.join(cwd, "home"),
        mode: "auto-accept-edits",
        ceiling: ["write", "edit"],
        projectAccess: async () => ({ status: 200, root: cwd }),
        resource: async (request: ResourceEvent) => {
          if (attachLink && request.file?.phase === "verify") {
            attachLink = false;
            await NodeFSP.link(existing, alias);
          }
          return { status: 200 };
        },
      });
      const hook = session.handlers.get("tool_call") as ToolCallHook;
      const ctx = { cwd, ui: { confirm: async () => assert.fail("unexpected confirmation") } };
      const write = session.nativeTools.get("write")!;
      const edit = session.nativeTools.get("edit")!;
      await NodeFSP.link(existing, alias);
      const args = { path: "note.txt", content: "new" };
      const decision = await hook(
        { toolName: "write", toolCallId: "linked-write", input: args },
        ctx,
      );
      if (decision === undefined) await expect(write("linked-write", args)).rejects.toThrow();
      const editArgs = { path: "note.txt", edits: [{ oldText: "original", newText: "new" }] };
      const editDecision = await hook(
        { toolName: "edit", toolCallId: "linked-edit", input: editArgs },
        ctx,
      );
      if (editDecision === undefined) await expect(edit("linked-edit", editArgs)).rejects.toThrow();
      expect(await NodeFSP.readFile(existing, "utf8")).toBe("original");
      expect(await NodeFSP.readFile(alias, "utf8")).toBe("original");
      await NodeFSP.unlink(alias);
      expect(
        await hook({ toolName: "write", toolCallId: "linked-after-open", input: args }, ctx),
      ).toBeUndefined();
      attachLink = true;
      await expect(write("linked-after-open", args)).rejects.toThrow();
      expect(await NodeFSP.readFile(existing, "utf8")).toBe("original");
      expect(await NodeFSP.readFile(alias, "utf8")).toBe("original");
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it.each(["win32", "darwin"] as const)(
    "handles workspace writes, Unicode edits, UI/host denials, replay, swaps, and revocation on %s",
    async (platform) => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "exodus-writes-"));
      try {
        const root = await NodeFSP.realpath(temp);
        const home = NodePath.join(root, "home");
        const workspace = NodePath.join(root, "workspace");
        const unicodeDir = NodePath.join(workspace, "中文 目录");
        const outsideDir = NodePath.join(root, "other-project");
        await Promise.all(
          [home, unicodeDir, outsideDir].map((dir) => NodeFSP.mkdir(dir, { recursive: true })),
        );
        const unicodeRel = "中文 目录/笔记 café.txt";
        const unicodeFile = NodePath.join(workspace, unicodeRel);
        const newFile = NodePath.join(unicodeDir, "新建 笔记.txt");
        const outsideFile = NodePath.join(outsideDir, "跨项目.txt");
        const outsideNote = NodePath.join(outsideDir, "note.txt");
        await NodeFSP.writeFile(unicodeFile, "第一行：旧内容\n第二行：保留\n", "utf8");
        await NodeFSP.writeFile(outsideNote, "outside-old\n", "utf8");

        let denyPreview = false;
        let revoked = false;
        let revokeVerify = false;
        let projectPrompts = 0;
        const events: ResourceEvent[] = [];
        const session = await openSession({
          platform,
          home,
          cwd: workspace,
          ceiling: ["read", "ls", "write", "edit", `mcp__exodus__${REQUEST_ACCESS}`],
          requestAccess: true,
          projectAccess: async (op) => {
            if (revoked) return { status: 403, reason: "revoked" };
            if (op.path === workspace || op.path.startsWith(workspace + NodePath.sep))
              return { status: 200, root: workspace };
            if (op.path === outsideFile && op.tool === "write") {
              if (op.requestId) return { status: 200, root: outsideDir };
              projectPrompts += 1;
              return { status: 202, requestId: "req-cross-write" };
            }
            return { status: 403, reason: "declined" };
          },
          resource: async (req) => {
            const event = req as ResourceEvent;
            events.push(event);
            if (revoked) throw new Error("Project access revoked");
            if (denyPreview && event.file?.phase === "preview") throw new Error("Host denied");
            if (revokeVerify && event.file?.phase === "verify") {
              if (
                event.file.toolCallId === "nested" &&
                !NodeFS.existsSync(NodePath.join(workspace, "新目录", "sub"))
              )
                return { status: 200 };
              throw new Error("Revoked");
            }
            return { status: 200 };
          },
        });
        assert.isTrue(session.nativeTools.has("write") && session.nativeTools.has("edit"));
        assert.include(session.active, "write");
        assert.include(session.active, "edit");

        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const write = session.nativeTools.get("write")!;
        const edit = session.nativeTools.get("edit")!;
        const confirms: string[] = [];
        const ui = (confirm: (title: string) => Promise<boolean>) => ({
          cwd: workspace,
          ui: { confirm },
        });
        const allowUi = ui(async (title) => {
          confirms.push(title);
          return true;
        });
        const noPrompt = ui(async () => assert.fail("UI confirm must not run here"));
        const check = (toolName: string, toolCallId: string, input: object, ctx = allowUi) =>
          hook({ toolName, toolCallId, input }, ctx);

        // UI decline vs host resource preview denial: both block without throwing.
        const uiIn = { path: "中文 目录/ui拒绝.txt", content: "no\n" };
        expect(
          await check(
            "write",
            "w-ui",
            uiIn,
            ui(async () => false),
          ),
        ).toMatchObject({
          block: true,
          reason: expect.stringContaining("declined"),
        });
        assert.isEmpty(events);
        denyPreview = true;
        const hostIn = { path: "中文 目录/host拒绝.txt", content: "no\n" };
        expect(await check("write", "w-host", hostIn)).toMatchObject({ block: true });
        denyPreview = false;
        assert.isFalse(NodeFS.existsSync(NodePath.join(unicodeDir, "ui拒绝.txt")));
        assert.isFalse(NodeFS.existsSync(NodePath.join(unicodeDir, "host拒绝.txt")));

        // Authorized workspace write creates a new file; edit updates an existing Unicode file.
        const newIn = { path: "中文 目录/新建 笔记.txt", content: "新增正文\nline 2\n" };
        expect(await check("write", "w-new", newIn)).toBeUndefined();
        assert.isFalse(NodeFS.existsSync(newFile));
        await write("w-new", newIn);
        expect(await NodeFSP.readFile(newFile, "utf8")).toBe("新增正文\nline 2\n");
        const wEvents = events.filter((e) => e.file?.toolCallId === "w-new");
        expect(wEvents.map((e) => e.file?.phase)).toEqual(["preview", "open", "verify"]);
        expect(wEvents[1]?.file?.resourceId).toBe(wEvents[2]?.file?.resourceId);

        const editIn = { path: unicodeRel, edits: [{ oldText: "旧内容", newText: "新内容 ✓" }] };
        expect(await check("edit", "e-uni", editIn)).toBeUndefined();
        await edit("e-uni", editIn);
        const updated = "第一行：新内容 ✓\n第二行：保留\n";
        expect(await NodeFSP.readFile(unicodeFile, "utf8")).toBe(updated);
        expect(confirms).toEqual(["Allow write?", "Allow write?", "Allow edit?"]);

        // One-time authorization rejects tampered arguments and cross-project replay.
        expect(
          await check("write", "w-t", { path: unicodeRel, content: "预期\n" }),
        ).toBeUndefined();
        await expect(write("w-t", { path: unicodeRel, content: "篡改\n" })).rejects.toThrow(
          "Invalid project approval",
        );
        const okEdit = { path: unicodeRel, edits: [{ oldText: "新内容 ✓", newText: "预期" }] };
        expect(await check("edit", "e-t", okEdit)).toBeUndefined();
        await expect(
          edit("e-t", { path: unicodeRel, edits: [{ oldText: "新内容 ✓", newText: "篡改" }] }),
        ).rejects.toThrow("Invalid project approval");
        expect(await NodeFSP.readFile(unicodeFile, "utf8")).toBe(updated);

        const crossIn = { path: outsideFile, content: "单次写入\n" };
        const priorConfirms = confirms.length;
        expect(projectPrompts).toBe(0);
        expect(await check("write", "w-cross", crossIn, noPrompt)).toBeUndefined();
        await write("w-cross", crossIn);
        await expect(write("w-cross", crossIn)).rejects.toThrow("Missing project approval");
        expect(await NodeFSP.readFile(outsideFile, "utf8")).toBe("单次写入\n");
        expect(projectPrompts).toBe(1);
        expect(confirms).toHaveLength(priorConfirms);
        const nextIn = { path: "中文 目录/another.txt", content: "not approved\n" };
        expect(
          await check(
            "write",
            "w-next",
            nextIn,
            ui(async (title) => {
              confirms.push(title);
              return false;
            }),
          ),
        ).toMatchObject({ block: true });
        expect(projectPrompts).toBe(1);
        expect(confirms.slice(priorConfirms)).toEqual(["Allow write?"]);
        expect(NodeFS.existsSync(NodePath.join(workspace, nextIn.path))).toBe(false);

        // Target replacement during/after approval keeps old content and creates no rejected file.
        if (HostProcess.Platform.defaultValue() !== "win32") {
          const safeDir = NodePath.join(workspace, "safe");
          const alias = NodePath.join(workspace, "alias");
          await NodeFSP.mkdir(safeDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(safeDir, "note.txt"), "safe-old\n", "utf8");
          await NodeFSP.symlink(safeDir, alias);
          const swapTo = async (target: string) => {
            await NodeFSP.unlink(alias);
            await NodeFSP.symlink(target, alias);
          };
          const swapOnConfirm = ui(async () => {
            await swapTo(outsideDir);
            return true;
          });
          const duringIn = { path: "alias/during.txt", content: "escaped\n" };
          expect(await check("write", "swap-ui", duringIn, swapOnConfirm)).toMatchObject({
            block: true,
          });
          await swapTo(safeDir);
          const swapW = { path: "alias/after.txt", content: "escaped\n" };
          const swapE = { path: "alias/note.txt", edits: [{ oldText: "safe-old", newText: "x" }] };
          expect(await check("write", "w-swap", swapW)).toBeUndefined();
          expect(await check("edit", "e-swap", swapE)).toBeUndefined();
          await swapTo(outsideDir);
          await expect(write("w-swap", swapW)).rejects.toThrow(/outside the current workspace/i);
          await expect(edit("e-swap", swapE)).rejects.toThrow(/outside the current workspace/i);
          for (const missing of [
            NodePath.join(outsideDir, "during.txt"),
            NodePath.join(outsideDir, "after.txt"),
            NodePath.join(safeDir, "after.txt"),
          ]) {
            assert.isFalse(NodeFS.existsSync(missing));
          }
          expect(await NodeFSP.readFile(outsideNote, "utf8")).toBe("outside-old\n");
          expect(await NodeFSP.readFile(NodePath.join(safeDir, "note.txt"), "utf8")).toBe(
            "safe-old\n",
          );
        }

        // Revocation before verify preserves old content; revocation before open creates no file.
        const revEdit = { path: unicodeRel, edits: [{ oldText: "新内容 ✓", newText: "撤权" }] };
        expect(await check("edit", "e-rev", revEdit)).toBeUndefined();
        revokeVerify = true;
        await expect(edit("e-rev", revEdit)).rejects.toThrow(/Revoked/);
        const lateWrite = { path: "中文 目录/late.txt", content: "blocked" };
        expect(await check("write", "late", lateWrite)).toBeUndefined();
        await expect(write("late", lateWrite)).rejects.toThrow(/Revoked/);
        expect(NodeFS.existsSync(NodePath.join(workspace, lateWrite.path))).toBe(false);
        const nested = { path: "新目录/sub/note.txt", content: "blocked" };
        expect(await check("write", "nested", nested)).toBeUndefined();
        await expect(write("nested", nested)).rejects.toThrow(/Revoked/);
        expect(NodeFS.existsSync(NodePath.join(workspace, "新目录"))).toBe(false);
        revokeVerify = false;
        expect(await check("write", "create-parents", nested)).toBeUndefined();
        await write("create-parents", nested);
        const permits = events.filter((event) => event.file?.toolCallId === "create-parents");
        expect(permits.map((event) => event.file?.phase)).toEqual([
          "preview",
          "open",
          "verify",
          "verify",
          "verify",
        ]);
        expect(permits.every((event) => event.path === NodePath.join(workspace, nested.path))).toBe(
          true,
        );
        expect(new Set(permits.slice(1).map((event) => event.file?.resourceId)).size).toBe(1);
        await expect(write("create-parents", nested)).rejects.toThrow("Missing project approval");
        expect(await NodeFSP.readFile(unicodeFile, "utf8")).toBe(updated);

        const revWrite = { path: "中文 目录/撤权拒绝.txt", content: "blocked\n" };
        expect(await check("write", "w-rev", revWrite)).toBeUndefined();
        revoked = true;
        await expect(write("w-rev", revWrite)).rejects.toThrow(/Project access revoked/);
        expect(await check("write", "w-rev-2", revWrite, noPrompt)).toMatchObject({ block: true });
        assert.isFalse(NodeFS.existsSync(NodePath.join(unicodeDir, "撤权拒绝.txt")));

        // Read-only ceilings and read-only project grants block writes and edits.
        const roFile = NodePath.join(workspace, "readonly.txt");
        await NodeFSP.writeFile(roFile, "keep\n", "utf8");
        const mutations = [
          ["write", { path: "ro-blocked.txt", content: "blocked\n" }],
          ["edit", { path: "readonly.txt", edits: [{ oldText: "keep", newText: "mutated" }] }],
        ] as const;
        for (const kind of ["ceiling", "grant"] as const) {
          let hostChecks = 0;
          const ro = await openSession({
            platform,
            home,
            cwd: workspace,
            mode: kind === "ceiling" ? "full-access" : "approval-required",
            ceiling: kind === "ceiling" ? ["read", "ls"] : ["read", "ls", "write", "edit"],
            projectAccess: async () => {
              hostChecks++;
              return { status: 403, reason: "read-only" };
            },
            resource: async (req) => {
              hostChecks++;
              if (req.tool === "write" || req.tool === "edit") throw new Error("read-only");
              return { status: 200 };
            },
          });
          const roHook = ro.handlers.get("tool_call") as ToolCallHook;
          if (kind === "ceiling") {
            assert.isFalse(ro.nativeTools.has("write") || ro.nativeTools.has("edit"));
            assert.notInclude(ro.active, "write");
            assert.notInclude(ro.active, "edit");
          } else {
            const readIn = { path: "readonly.txt" };
            expect(
              await roHook({ toolName: "read", toolCallId: "ro-r", input: readIn }, noPrompt),
            ).toBeUndefined();
            expect(await ro.nativeTools.get("read")!("ro-r", readIn)).toMatchObject({
              content: [{ type: "text", text: expect.stringContaining("keep") }],
            });
          }
          for (const [toolName, input] of mutations) {
            expect(
              await roHook({ toolName, toolCallId: `${kind}-${toolName}`, input }, noPrompt),
            ).toMatchObject({ block: true });
            if (kind === "grant") {
              await expect(
                ro.nativeTools.get(toolName)!(`${kind}-${toolName}`, input),
              ).rejects.toThrow("Missing project approval");
            }
          }
          if (kind === "ceiling") assert.equal(hostChecks, 0);
        }
        assert.isFalse(NodeFS.existsSync(NodePath.join(workspace, "ro-blocked.txt")));
        expect(await NodeFSP.readFile(roFile, "utf8")).toBe("keep\n");
      } finally {
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );

  it.each(["win32", "darwin"] as const)(
    "cancels queued and pending file changes before creation or truncation on %s",
    async (platform) => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "pi-write-abort-"));
      try {
        const cwd = await NodeFSP.realpath(temp);
        const original = NodePath.join(cwd, "original.txt");
        await NodeFSP.writeFile(original, "before");
        const home = NodePath.join(cwd, "home");
        await NodeFSP.mkdir(home);
        let onPermit: (
          file: NonNullable<ResourceEvent["file"]>,
          signal?: AbortSignal,
        ) => Promise<void>;
        const session = await openSession({
          platform,
          cwd,
          home,
          mode: "auto-accept-edits",
          ceiling: ["write", "edit"],
          projectAccess: async () => ({ status: 200, root: cwd }),
          resource: async (request, signal) => {
            const file = (request as ResourceEvent).file;
            if (file && file.phase !== "preview") await onPermit(file, signal);
            return { status: 200 };
          },
        });
        const hook = session.handlers.get("tool_call") as ToolCallHook;
        const ctx = { cwd, ui: { confirm: async () => assert.fail("unexpected confirmation") } };
        const admit = async (toolName: "write" | "edit", toolCallId: string, path: string) => {
          const input =
            toolName === "write"
              ? { path, content: "after" }
              : { path, edits: [{ oldText: "before", newText: "after" }] };
          expect(await hook({ toolName, toolCallId, input }, ctx)).toBeUndefined();
          return (signal?: AbortSignal) =>
            session.nativeTools.get(toolName)!(toolCallId, input, signal);
        };
        for (const [tool, path, phase, occurrence] of [
          ["write", "original.txt", "open", 1],
          ["write", "original.txt", "verify", 1],
          ["edit", "original.txt", "open", 1],
          ["edit", "original.txt", "verify", 1],
          ["write", "new/note", "verify", 1],
          ["write", "new/note", "verify", 2],
        ] as const) {
          const controller = new AbortController();
          let count = 0;
          onPermit = async (file, signal) => {
            expect(signal).toBe(controller.signal);
            // Simulate a late success from a host which already decided.
            if (file.phase === phase && ++count === occurrence) controller.abort();
          };
          const run = await admit(tool, [tool, path, phase, occurrence].join("-"), path);
          await expect(run(controller.signal)).rejects.toThrow(/aborted/i);
          expect(await NodeFSP.readFile(original, "utf8")).toBe("before");
          expect(NodeFS.existsSync(NodePath.join(cwd, "new"))).toBe(false);
        }

        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const first = await admit("write", "first", "original.txt");
        const queued = await admit("write", "second", "original.txt");
        const controller = new AbortController();
        onPermit = async (file) => {
          expect(file.toolCallId).toBe("first");
          entered.resolve();
          await release.promise;
        };
        const writing = first();
        await entered.promise;
        const rejected = expect(queued(controller.signal)).rejects.toThrow(/aborted/i);
        controller.abort();
        release.resolve();
        await Promise.all([writing, rejected]);
        expect(await NodeFSP.readFile(original, "utf8")).toBe("after");
      } finally {
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );
});
