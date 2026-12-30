// @effect-diagnostics nodeBuiltinImport:off -- Pi extensions run outside Effect; these tests exercise their native filesystem boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import {
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  detectSupportedImageMimeTypeFromFile,
} from "@earendil-works/pi-coding-agent";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";

import { MANAGED_FILESYSTEM_EXTENSION_SOURCE } from "../../../src/server/protocol/filesystem/managedFilesystemExtensionSource.ts";
import { PROTECTED_HOME_EXTENSION_SOURCE } from "../../../src/server/protocol/filesystem/protectedHomeExtensionSource.ts";
import { desktopToolPolicy } from "../../../src/server/protocol/mcp/desktopToolPolicy.ts";
import { NATIVE_TOOL_APPROVAL_SOURCE } from "../../../src/server/protocol/mcp/toolApprovalExtensionSource.ts";
import {
  MACOS_PI_CAPABILITY_NOTE,
  WINDOWS_PI_CAPABILITY_NOTE,
} from "../../../src/server/protocol/mcpExtensionSource.ts";

type ToolExecute = (
  id: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
  onUpdate?: unknown,
  ctx?: { cwd?: string },
) => Promise<{
  content: Array<{ type: string; text?: string; mimeType?: string; data?: string }>;
}>;

// Minimal valid 1x1 RGBA PNG (IHDR + IDAT + IEND) for image sniff tests.
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000d49444154789c63f8cfc0f01f00050001ff89993d1d0000000049454e44ae426082",
  "hex",
);

function loadManagedFilesystemHarness(options: {
  platform: NodeJS.Platform;
  cwd: string;
  home: string;
  env?: NodeJS.ProcessEnv;
  allows?: ReadonlyArray<string>;
  nodeFS?: typeof NodeFS;
  nodeFSP?: typeof NodeFSP;
  nodePath?: typeof NodePath;
  detectImageFromFile?: (path: string) => Promise<string | null>;
}) {
  const registered = new Map<string, ToolExecute>();
  const allowsSet = new Set(options.allows ?? ["read", "ls"]);
  const source = NodeModule.stripTypeScriptTypes(
    `${PROTECTED_HOME_EXTENSION_SOURCE}\n${NATIVE_TOOL_APPROVAL_SOURCE}\n${MANAGED_FILESYSTEM_EXTENSION_SOURCE}\n` +
      `registerManagedFilesystemTools(pi, allows, authorizeWrite);\n` +
      `({ registered, pendingScopes, protectedNativeToolCall, assertAllowedNativePath, isProtectedNativePath, resolveNativeInput, detectSupportedImageMimeTypeFromBuffer, requiresProjectApproval });`,
  );
  const exports = NodeVM.runInNewContext(source, {
    // Pi classifies aborts and timeouts with instanceof Error in the calling realm.
    Error,
    Buffer,
    process: {
      env: options.env ?? {},
      platform: options.platform,
      cwd: () => options.cwd,
      pid: process.pid,
      getBuiltinModule: process.getBuiltinModule,
    },
    NodeCrypto,
    NodeFS: options.nodeFS ?? NodeFS,
    NodeFSP: options.nodeFSP ?? NodeFSP,
    NodeOS: { homedir: () => options.home },
    NodePath: options.nodePath ?? NodePath,
    fileURLToPath: NodeURL.fileURLToPath,
    toolInputSummary: (input: unknown) => JSON.stringify(input),
    createReadToolDefinition,
    createWriteToolDefinition,
    createEditToolDefinition,
    createLsToolDefinition,
    createGrepToolDefinition,
    createFindToolDefinition,
    detectSupportedImageMimeTypeFromFile:
      options.detectImageFromFile ?? detectSupportedImageMimeTypeFromFile,
    allows: (name: string) => allowsSet.has(name),
    canInvokeBridgeTool: (name: string) => allowsSet.has(name),
    CAPABILITY_NOTE:
      options.platform === "darwin" ? MACOS_PI_CAPABILITY_NOTE : WINDOWS_PI_CAPABILITY_NOTE,
    FILE_CHANGE_TOOLS: new Set<string>(desktopToolPolicy.changes),
    READ_ONLY_TOOLS: new Set<string>(desktopToolPolicy.reads),
    SHELL_TOOLS: new Set<string>(desktopToolPolicy.shells),
    guard: { resource: async () => ({ status: 200 }) },
    allowedSkills: undefined,
    authorizeWrite: async () => undefined,
    registered,
    pi: {
      registerTool: (tool: { name: string; execute: ToolExecute }) => {
        registered.set(tool.name, tool.execute);
      },
    },
  }) as {
    registered: Map<string, ToolExecute>;
    pendingScopes: Map<
      string,
      { operation: { id: string; path: string; tool: string }; root: string }
    >;
    protectedNativeToolCall: (
      input: Record<string, unknown>,
      cwd: string,
      tool: string,
    ) => { block: true; reason: string } | undefined;
    assertAllowedNativePath: (path: string, cwd: string, tool: string) => string;
    isProtectedNativePath: (path: string, cwd: string, tool: string) => boolean;
    resolveNativeInput: (raw: string, cwd: string) => string;
    detectSupportedImageMimeTypeFromBuffer: (buffer: Buffer) => string | null;
    requiresProjectApproval: (tool: string) => boolean;
  };
  return exports;
}

describe("managedFilesystemExtensionSource (native read/ls)", () => {
  it("registers only read and ls when allows excludes write, edit, grep, and find", () => {
    const harness = loadManagedFilesystemHarness({
      platform: "win32",
      cwd: "/fixture",
      home: "/fixture/home",
      allows: ["read", "ls"],
    });
    assert.sameMembers([...harness.registered.keys()], ["read", "ls"]);
    assert.isFalse(harness.requiresProjectApproval("read"));
    assert.isFalse(harness.requiresProjectApproval("ls"));
    assert.isTrue(harness.requiresProjectApproval("write"));
    assert.isTrue(harness.requiresProjectApproval("edit"));
    assert.isTrue(harness.requiresProjectApproval("bash"));
    assert.isTrue(harness.requiresProjectApproval("powershell"));
    expect(harness.detectSupportedImageMimeTypeFromBuffer(TINY_PNG)).toBe("image/png");
    expect(
      harness.detectSupportedImageMimeTypeFromBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    ).toBe("image/jpeg");
    expect(
      harness.detectSupportedImageMimeTypeFromBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xf7])),
    ).toBe(null);
    expect(harness.detectSupportedImageMimeTypeFromBuffer(Buffer.from("GIF89a"))).toBe("image/gif");
    expect(harness.detectSupportedImageMimeTypeFromBuffer(Buffer.from("RIFF1234WEBP"))).toBe(
      "image/webp",
    );
    expect(harness.detectSupportedImageMimeTypeFromBuffer(Buffer.from("plain text"))).toBe(null);
  });

  it("reads text and image files through a single verified handle on desktop platforms without second path opens", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-read-"));
    try {
      const root = await NodeFSP.realpath(temp);
      const home = NodePath.join(root, "home");
      const cwd = NodePath.join(root, "work");
      const subdir = NodePath.join(cwd, "测试 目录");
      await NodeFSP.mkdir(home, { recursive: true });
      await NodeFSP.mkdir(subdir, { recursive: true });
      const textFile = NodePath.join(subdir, "笔记 空格.txt");
      const imageFile = NodePath.join(subdir, "图标 示例.png");
      await NodeFSP.writeFile(textFile, "第一行\nsecond line\n", "utf8");
      await NodeFSP.writeFile(imageFile, TINY_PNG);

      for (const platform of ["win32", "darwin"] as const) {
        const openedPaths: string[] = [];
        let filePathSniffCalls = 0;
        const wrappedFSP: typeof NodeFSP = {
          ...NodeFSP,
          open: (async (...args: Parameters<typeof NodeFSP.open>) => {
            openedPaths.push(String(args[0]));
            return NodeFSP.open(...args);
          }) as typeof NodeFSP.open,
        };
        const harness = loadManagedFilesystemHarness({
          platform,
          cwd,
          home,
          nodeFSP: wrappedFSP,
          detectImageFromFile: async () => {
            filePathSniffCalls++;
            throw new Error("Uncontrolled second path sniff must not run on non-Linux.");
          },
        });
        const read = harness.registered.get("read")!;

        const textResult = await read("read-text", { path: "测试 目录/笔记 空格.txt" });
        expect(textResult.content[0]?.text).toBe("第一行\nsecond line\n");
        expect(openedPaths).toEqual([textFile]);
        expect(filePathSniffCalls).toBe(0);

        openedPaths.length = 0;
        const imageResult = await read("read-image", { path: "测试 目录/图标 示例.png" });
        expect(imageResult.content.some((block) => block.type === "image")).toBe(true);
        expect(imageResult.content.find((block) => block.type === "image")?.mimeType).toBe(
          "image/png",
        );
        expect(openedPaths).toEqual([imageFile]);
        expect(filePathSniffCalls).toBe(0);

        // Reading a directory returns an EISDIR file-type error without calling fs.open on it.
        openedPaths.length = 0;
        await expect(read("read-dir", { path: "." })).rejects.toMatchObject({ code: "EISDIR" });
        expect(openedPaths).toEqual([]);
      }
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it("enumerates directories on Windows and macOS without fs.open on directories and filters out-of-bounds links", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-ls-"));
    let roDir: string | undefined;
    try {
      const root = await NodeFSP.realpath(temp);
      const home = NodePath.join(root, "home");
      const protectedDir = NodePath.join(home, ".t3");
      const outsideDir = NodePath.join(root, "outside");
      const cwd = NodePath.join(root, "work");
      const insideDir = NodePath.join(cwd, "中文 子目录");
      roDir = NodePath.join(cwd, "只读 目录");
      await NodeFSP.mkdir(protectedDir, { recursive: true });
      await NodeFSP.mkdir(outsideDir, { recursive: true });
      await NodeFSP.mkdir(insideDir, { recursive: true });
      await NodeFSP.mkdir(roDir, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(cwd, "普通 文件.txt"), "ok");
      await NodeFSP.writeFile(NodePath.join(roDir, "只读笔记.txt"), "readonly");
      await NodeFSP.writeFile(NodePath.join(outsideDir, "secret.txt"), "outside");
      await NodeFSP.writeFile(NodePath.join(protectedDir, "token.txt"), "secret");
      const dirLinkType = HostProcess.Platform.defaultValue() === "win32" ? "junction" : undefined;
      await NodeFSP.symlink(insideDir, NodePath.join(cwd, "valid-link"), dirLinkType);
      await NodeFSP.symlink(outsideDir, NodePath.join(cwd, "escape-link"), dirLinkType);
      await NodeFSP.symlink(protectedDir, NodePath.join(cwd, "protected-link"), dirLinkType);
      await NodeFSP.symlink(
        NodePath.join(cwd, "missing-target"),
        NodePath.join(cwd, "dangling"),
        dirLinkType,
      );
      if (HostProcess.Platform.defaultValue() !== "win32") await NodeFSP.chmod(roDir, 0o555);

      for (const platform of ["win32", "darwin"] as const) {
        let openCalls = 0;
        const wrappedFSP: typeof NodeFSP = {
          ...NodeFSP,
          open: (async (...args: Parameters<typeof NodeFSP.open>) => {
            openCalls++;
            const stat = await NodeFSP.lstat(String(args[0]));
            if (stat.isDirectory()) {
              throw Object.assign(new Error("EISDIR: Windows cannot open directories"), {
                code: "EISDIR",
              });
            }
            return NodeFSP.open(...args);
          }) as typeof NodeFSP.open,
        };
        const harness = loadManagedFilesystemHarness({
          platform,
          cwd,
          home,
          nodeFSP: wrappedFSP,
        });
        const ls = harness.registered.get("ls")!;
        const listed = await ls("ls-root", { path: "." });
        const lines = (listed.content[0]?.text ?? "").split("\n");
        expect(lines).toContain("普通 文件.txt");
        expect(lines).toContain("中文 子目录/");
        expect(lines).toContain("只读 目录/");
        expect(lines).toContain("valid-link/");
        expect(lines).not.toContain("escape-link");
        expect(lines).not.toContain("escape-link/");
        expect(lines).not.toContain("protected-link");
        expect(lines).not.toContain("protected-link/");
        expect(lines).not.toContain("dangling");
        expect(openCalls).toBe(0);

        const roListed = await ls("ls-readonly", { path: "只读 目录" });
        expect(roListed.content[0]?.text).toBe("只读笔记.txt");
        expect(openCalls).toBe(0);

        await expect(ls("ls-file", { path: "普通 文件.txt" })).rejects.toThrow("Not a directory");
      }
    } finally {
      if (roDir && HostProcess.Platform.defaultValue() !== "win32") {
        await NodeFSP.chmod(roDir, 0o755).catch(() => undefined);
      }
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it("refreshes protected roots per listing without rescanning the home for every child", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-list-"));
    try {
      const root = await NodeFSP.realpath(temp);
      const home = NodePath.join(root, "home");
      const cwd = NodePath.join(root, "project");
      await NodeFSP.mkdir(home);
      await NodeFSP.mkdir(cwd);
      let scans = 0;
      const { registered } = loadManagedFilesystemHarness({
        platform: "darwin",
        cwd,
        home,
        nodeFS: {
          ...NodeFS,
          readdirSync: ((path: string) => {
            if (path === home) scans++;
            return NodeFS.readdirSync(path);
          }) as typeof NodeFS.readdirSync,
        },
      });
      const ls = registered.get("ls")!;
      await ls("empty", { path: "." });
      const emptyScans = scans;
      expect(emptyScans).toBeGreaterThan(0);
      for (let i = 0; i < 32; i++) await NodeFSP.writeFile(NodePath.join(cwd, String(i)), "");
      scans = 0;
      const listing = await ls("populated", { path: "." });
      expect(listing.content[0]?.text?.split("\n")).toHaveLength(32);
      expect(scans).toBe(emptyScans);
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it("refuses to return ls results when the target directory is retargeted mid-enumeration", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-race-ls-"));
    try {
      const root = await NodeFSP.realpath(temp);
      const home = NodePath.join(root, "home");
      const cwd = NodePath.join(root, "work");
      const safeDir = NodePath.join(cwd, "safe");
      const outsideDir = NodePath.join(root, "outside");
      const alias = NodePath.join(cwd, "alias");
      await NodeFSP.mkdir(home, { recursive: true });
      await NodeFSP.mkdir(safeDir, { recursive: true });
      await NodeFSP.mkdir(outsideDir, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(safeDir, "ok.txt"), "safe");
      await NodeFSP.writeFile(NodePath.join(outsideDir, "leaked.txt"), "secret");
      const dirLinkType = HostProcess.Platform.defaultValue() === "win32" ? "junction" : undefined;
      await NodeFSP.symlink(safeDir, alias, dirLinkType);

      let swapped = false;
      const wrappedFSP: typeof NodeFSP = {
        ...NodeFSP,
        readdir: (async (...args: Parameters<typeof NodeFSP.readdir>) => {
          const result = await NodeFSP.readdir(...args);
          if (!swapped) {
            swapped = true;
            await NodeFSP.unlink(alias);
            await NodeFSP.symlink(outsideDir, alias, dirLinkType);
          }
          return result;
        }) as typeof NodeFSP.readdir,
      };
      const harness = loadManagedFilesystemHarness({
        platform: "win32",
        cwd,
        home,
        nodeFSP: wrappedFSP,
      });
      await expect(harness.registered.get("ls")!("race-ls", { path: "alias" })).rejects.toThrow(
        "Access outside the current workspace is denied",
      );

      // Replacing the directory itself with another directory (inode change) mid-ls also fails closed.
      const swapTarget = NodePath.join(cwd, "swap-target");
      const swapBackup = NodePath.join(cwd, "swap-backup");
      const swapReplacement = NodePath.join(cwd, "swap-replacement");
      await NodeFSP.mkdir(swapTarget);
      await NodeFSP.mkdir(swapReplacement);
      await NodeFSP.writeFile(NodePath.join(swapTarget, "a.txt"), "a");
      await NodeFSP.writeFile(NodePath.join(swapReplacement, "b.txt"), "b");
      let replacedIno = false;
      const inoHarness = loadManagedFilesystemHarness({
        platform: "win32",
        cwd,
        home,
        nodeFSP: {
          ...NodeFSP,
          readdir: (async (...args: Parameters<typeof NodeFSP.readdir>) => {
            const result = await NodeFSP.readdir(...args);
            if (!replacedIno) {
              replacedIno = true;
              await NodeFSP.rename(swapTarget, swapBackup);
              await NodeFSP.rename(swapReplacement, swapTarget);
            }
            return result;
          }) as typeof NodeFSP.readdir,
        },
      });
      await expect(
        inoHarness.registered.get("ls")!("race-ls-ino", { path: "swap-target" }),
      ).rejects.toThrow("Pi could not verify the directory path.");
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "refuses read when an alias or file identity changes mid-read",
    async () => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-race-read-"));
      try {
        const root = await NodeFSP.realpath(temp);
        const home = NodePath.join(root, "home");
        const cwd = NodePath.join(root, "work");
        const outside = NodePath.join(root, "outside");
        await NodeFSP.mkdir(home, { recursive: true });
        await NodeFSP.mkdir(cwd, { recursive: true });
        await NodeFSP.mkdir(outside, { recursive: true });
        const safeFile = NodePath.join(cwd, "safe.txt");
        const secretFile = NodePath.join(outside, "secret.txt");
        const alias = NodePath.join(cwd, "alias.txt");
        await NodeFSP.writeFile(safeFile, "safe-content");
        await NodeFSP.writeFile(secretFile, "secret-content");
        await NodeFSP.symlink(safeFile, alias);

        // Swap alias after handle open (before streaming reads).
        let swapped = false;
        const wrappedFSP: typeof NodeFSP = {
          ...NodeFSP,
          open: (async (...args: Parameters<typeof NodeFSP.open>) => {
            const handle = await NodeFSP.open(...args);
            const originalRead = handle.read.bind(handle);
            handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
              const result = await originalRead(...readArgs);
              if (!swapped) {
                swapped = true;
                await NodeFSP.unlink(alias);
                await NodeFSP.symlink(secretFile, alias);
              }
              return result;
            }) as typeof handle.read;
            return handle;
          }) as typeof NodeFSP.open,
        };
        const harness = loadManagedFilesystemHarness({
          platform: "darwin",
          cwd,
          home,
          nodeFSP: wrappedFSP,
        });
        await expect(
          harness.registered.get("read")!("race-read", { path: "alias.txt" }),
        ).rejects.toThrow("Access outside the current workspace is denied");
      } finally {
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );

  it("enforces Windows drive letters, UNC/device/ADS/reserved paths, case-insensitivity, junctions, and system paths", () => {
    const home = "C:\\Users\\Alice";
    const cwd = "C:\\Users\\Alice\\Work";
    const realMap = new Map<string, string>([
      ["c:\\users\\alice", home],
      ["c:\\users\\alice\\work", cwd],
      ["c:\\users\\alice\\work\\sub", "C:\\Users\\Alice\\Work\\Sub"],
      [
        "c:\\users\\alice\\work\\sub\\中文 空格.txt",
        "\\\\?\\C:\\Users\\Alice\\Work\\Sub\\中文 空格.txt",
      ],
      ["c:\\users\\alice\\work\\junction-outside", "D:\\Other\\Secret"],
      ["c:\\users\\alice\\work\\junction-windows", "C:\\Windows\\System32"],
      ["c:\\users\\alice\\work\\junction-unc", "\\\\evil-host\\share\\secret.txt"],
      ["c:\\users\\alice\\.t3", "C:\\Users\\Alice\\.t3"],
      ["c:\\users\\alice\\.t3\\config.json", "C:\\Users\\Alice\\.t3\\config.json"],
      ["c:\\windows", "C:\\Windows"],
      ["c:\\windows\\system32", "C:\\Windows\\System32"],
      ["c:\\windows\\system32\\drivers\\etc\\hosts", "C:\\Windows\\System32\\drivers\\etc\\hosts"],
      ["c:\\programdata", "C:\\ProgramData"],
      ["d:\\other\\secret", "D:\\Other\\Secret"],
    ]);
    const touchedFsPaths: string[] = [];
    const lookupKey = (p: string) => p.replaceAll("/", "\\").toLowerCase();
    const realpathImpl = (p: string) => {
      touchedFsPaths.push(p);
      const hit = realMap.get(lookupKey(p));
      if (hit !== undefined) return hit;
      throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
    };
    const mockRealpath = Object.assign(realpathImpl, { native: realpathImpl });
    const mockFS = {
      ...NodeFS,
      realpathSync: mockRealpath,
      lstatSync: (p: string) => {
        touchedFsPaths.push(p);
        if (realMap.has(lookupKey(p))) {
          return {
            isSymbolicLink: () => p.toLowerCase().includes("junction"),
            isDirectory: () => true,
          };
        }
        return undefined;
      },
      existsSync: (p: string) => {
        touchedFsPaths.push(p);
        return realMap.has(lookupKey(p));
      },
      readdirSync: () => [".env", ".ENV.local"],
    } as unknown as typeof NodeFS;

    const harness = loadManagedFilesystemHarness({
      platform: "win32",
      cwd,
      home,
      env: {
        USERPROFILE: home,
        SystemDrive: "C:",
        SystemRoot: "C:\\Windows",
        WINDIR: "C:\\Windows",
        ProgramData: "C:\\ProgramData",
        APPDATA: "C:\\Users\\Alice\\AppData\\Roaming",
        LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local",
      },
      nodeFS: mockFS,
      nodePath: NodePath.win32,
    });

    // Allowed: case-insensitive drive/folder, forward slashes, \\?\C:\ from native realpath, spaces & Chinese.
    expect(
      harness.assertAllowedNativePath("c:/users/alice/work/sub/中文 空格.txt", cwd, "read"),
    ).toBe("C:\\Users\\Alice\\Work\\Sub\\中文 空格.txt");
    expect(harness.resolveNativeInput("/mnt/c/Users/Alice/Work/Sub", cwd)).toBe(
      "C:\\Users\\Alice\\Work\\Sub",
    );

    // UNC, WSL share, Win32 device/verbatim, drive-relative, ADS, reserved device names:
    // rejected BEFORE any filesystem touch (no NTLM probe).
    touchedFsPaths.length = 0;
    for (const bad of [
      "\\\\server\\share\\file.txt",
      "//server/share/file.txt",
      "\\\\wsl$\\Ubuntu\\etc\\passwd",
      "\\\\wsl.localhost\\Ubuntu\\home",
      "\\\\?\\C:\\Windows\\win.ini",
      "\\\\.\\PhysicalDrive0",
      "C:relative.txt",
      "C:\\Users\\Alice\\Work\\note.txt:stream",
      "C:\\Users\\Alice\\Work\\note.txt::$DATA",
      "C:\\Users\\Alice\\Work\\CON",
      "C:\\Users\\Alice\\Work\\nul.txt",
    ]) {
      expect(harness.protectedNativeToolCall({ path: bad }, cwd, "read")).toMatchObject({
        block: true,
        reason: "Protected host paths are unavailable to Pi tools.",
      });
    }
    expect(touchedFsPaths).toEqual([]);

    // System & sensitive paths (case-insensitive) and junctions pointing to protected/UNC targets.
    for (const protectedPath of [
      "c:\\windows\\system32\\drivers\\etc\\hosts",
      "C:\\PROGRAMDATA\\secret",
      "C:\\System Volume Information\\data",
      "D:\\$Recycle.Bin\\item",
      "c:\\users\\alice\\.T3\\config.json",
      "c:\\users\\alice\\.ENV",
      "C:\\Users\\Alice\\.ssh\\id_ed25519",
      "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Credentials\\cred",
      "C:\\Users\\Alice\\Work\\junction-windows",
      "C:\\Users\\Alice\\Work\\junction-unc",
    ]) {
      expect(harness.protectedNativeToolCall({ path: protectedPath }, cwd, "read")).toMatchObject({
        block: true,
        reason: "Protected host paths are unavailable to Pi tools.",
      });
    }

    // Cross-drive and outside-workspace junction report outside-workspace denial.
    expect(
      harness.protectedNativeToolCall({ path: "D:\\Other\\Secret" }, cwd, "read"),
    ).toMatchObject({
      block: true,
      reason: expect.stringContaining("Access outside the current workspace is denied"),
    });
    expect(
      harness.protectedNativeToolCall(
        { path: "C:\\Users\\Alice\\Work\\junction-outside" },
        cwd,
        "ls",
      ),
    ).toMatchObject({
      block: true,
      reason: expect.stringContaining("Access outside the current workspace is denied"),
    });
  });

  it("enforces macOS case-insensitive and Unicode NFC/NFD protected/system directories while allowing /private/var/folders", () => {
    const home = "/Users/Ren\u00e9";
    const cwd = "/private/var/folders/ab/cd/T/work";
    const realMap = new Map<string, string>([
      [home, home],
      [cwd, cwd],
      [`${cwd}/caf\u00e9`, `${cwd}/caf\u00e9`],
      [`${cwd}/cafe\u0301`, `${cwd}/caf\u00e9`],
      [`${cwd}/caf\u00e9/笔记.txt`, `${cwd}/caf\u00e9/笔记.txt`],
      [`${cwd}/cafe\u0301/笔记.txt`, `${cwd}/caf\u00e9/笔记.txt`],
      ["/etc", "/private/etc"],
      ["/etc/passwd", "/private/etc/passwd"],
      ["/private/etc/passwd", "/private/etc/passwd"],
      ["/System/Library", "/System/Library"],
    ]);
    const realpathImpl = (p: string) => {
      const hit = realMap.get(p);
      if (hit !== undefined) return hit;
      throw Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
    };
    const mockRealpath = Object.assign(realpathImpl, { native: realpathImpl });
    const mockFS = {
      ...NodeFS,
      realpathSync: mockRealpath,
      lstatSync: (p: string) => (realMap.has(p) ? { isSymbolicLink: () => false } : undefined),
      existsSync: (p: string) => realMap.has(p),
      readdirSync: () => [".env"],
    } as unknown as typeof NodeFS;

    const harness = loadManagedFilesystemHarness({
      platform: "darwin",
      cwd,
      home,
      nodeFS: mockFS,
      nodePath: NodePath.posix,
    });

    // Temp workspace in /private/var/folders and NFC/NFD Unicode paths remain allowed.
    expect(harness.assertAllowedNativePath(`${cwd}/cafe\u0301/笔记.txt`, cwd, "read")).toBe(
      `${cwd}/caf\u00e9/笔记.txt`,
    );

    // System & sensitive paths denied regardless of case or NFC/NFD normalization.
    for (const denied of [
      "/System/Library",
      "/system/library/CoreServices",
      "/Library/Preferences",
      "/etc/passwd",
      "/PRIVATE/ETC/hosts",
      "/var/db/dslocal",
      "/private/var/root/.zsh_history",
      `/Users/Rene\u0301/.T3/config`,
      `/users/ren\u00e9/.ENV`,
      `${home}/Library/Keychains/login.keychain-db`,
      `${home}/.ssh/id_ed25519`,
    ]) {
      expect(harness.protectedNativeToolCall({ path: denied }, cwd, "read")).toMatchObject({
        block: true,
        reason: "Protected host paths are unavailable to Pi tools.",
      });
    }
  });

  it("supports single-use cross-project scope for desktop read/ls and denies replay after revocation", async () => {
    const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-scope-"));
    try {
      const root = await NodeFSP.realpath(temp);
      const home = NodePath.join(root, "home");
      const cwd = NodePath.join(root, "project-a");
      const other = NodePath.join(root, "project-b");
      await NodeFSP.mkdir(home, { recursive: true });
      await NodeFSP.mkdir(cwd, { recursive: true });
      await NodeFSP.mkdir(other, { recursive: true });
      const otherFile = NodePath.join(other, "shared 笔记.txt");
      await NodeFSP.writeFile(otherFile, "granted once");

      const harness = loadManagedFilesystemHarness({
        platform: "win32",
        cwd,
        home,
      });
      const read = harness.registered.get("read")!;
      const ls = harness.registered.get("ls")!;

      // Denied without scope.
      await expect(read("no-scope-read", { path: otherFile })).rejects.toThrow(
        "Access outside the current workspace is denied",
      );
      await expect(ls("no-scope-ls", { path: other })).rejects.toThrow(
        "Access outside the current workspace is denied",
      );

      // Listing may inspect child metadata, but cannot use the parent permit to list a child.
      const child = NodePath.join(other, "nested");
      await NodeFSP.mkdir(child);
      harness.pendingScopes.set("child-ls", {
        operation: { id: "op-parent", tool: "ls", path: other },
        root: other,
      });
      await expect(ls("child-ls", { path: child })).rejects.toThrow("Invalid project approval.");

      // Single-use scope authorizes once, then replay fails closed.
      harness.pendingScopes.set("call-ls", {
        operation: { id: "op-ls", tool: "ls", path: other },
        root: other,
      });
      expect((await ls("call-ls", { path: other })).content[0]?.text).toContain("shared 笔记.txt");
      await expect(ls("call-ls", { path: other })).rejects.toThrow(
        "Access outside the current workspace is denied",
      );

      harness.pendingScopes.set("call-read", {
        operation: { id: "op-read", tool: "read", path: otherFile },
        root: other,
      });
      expect((await read("call-read", { path: otherFile })).content[0]?.text).toBe("granted once");
      await expect(read("call-read", { path: otherFile })).rejects.toThrow(
        "Access outside the current workspace is denied",
      );
    } finally {
      await NodeFSP.rm(temp, { recursive: true, force: true });
    }
  });

  it.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "preserves Linux /proc/self/fd descriptor verification for read and ls",
    async () => {
      const temp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "managed-fs-linux-"));
      try {
        const root = await NodeFSP.realpath(temp);
        const home = NodePath.join(root, "home");
        const cwd = NodePath.join(root, "work");
        await NodeFSP.mkdir(home, { recursive: true });
        await NodeFSP.mkdir(cwd, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(cwd, "说明.txt"), "linux ok");

        const realpathCalls: string[] = [];
        const nativeRealpath = NodeFS.realpathSync.native;
        const wrappedRealpath = Object.assign(
          (p: NodeFS.PathLike) => {
            realpathCalls.push(String(p));
            return NodeFS.realpathSync(p);
          },
          {
            native: (p: NodeFS.PathLike) => {
              realpathCalls.push(String(p));
              return nativeRealpath(p);
            },
          },
        ) as typeof NodeFS.realpathSync;
        const harness = loadManagedFilesystemHarness({
          platform: "linux",
          cwd,
          home,
          nodeFS: { ...NodeFS, realpathSync: wrappedRealpath },
        });
        expect(
          (await harness.registered.get("read")!("linux-read", { path: "说明.txt" })).content[0]
            ?.text,
        ).toBe("linux ok");
        expect(realpathCalls.some((p) => p.startsWith("/proc/self/fd/"))).toBe(true);

        realpathCalls.length = 0;
        expect(
          (await harness.registered.get("ls")!("linux-ls", { path: "." })).content[0]?.text,
        ).toBe("说明.txt");
        expect(realpathCalls.some((p) => p.startsWith("/proc/self/fd/"))).toBe(true);
      } finally {
        await NodeFSP.rm(temp, { recursive: true, force: true });
      }
    },
  );
});
