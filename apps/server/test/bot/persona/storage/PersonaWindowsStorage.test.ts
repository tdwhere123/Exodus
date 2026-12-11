import * as NodePathLayer from "@effect/platform-node/NodePath";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  hasCode,
  isUnsafePath,
  type PersonaFileContext,
  sha256Hex,
  UnsafePersonaPath,
} from "../../../../src/bot/persona/storage/PersonaFiles.ts";
import {
  parseWindowsPersonaRoot,
  withinWindowsPersonaDirectories,
} from "../../../../src/bot/persona/storage/PersonaWindowsDirectories.ts";
import {
  decodeByHandleFileInfo,
  decodeDirectoryEntries,
  encodeClearReadonlyBasicInfo,
  encodeFileLinkInfo,
  encodeObjectAttributesBlock,
  FILE_ATTRIBUTE_DEVICE,
  FILE_ATTRIBUTE_DIRECTORY,
  FILE_ATTRIBUTE_NORMAL,
  FILE_ATTRIBUTE_READONLY,
  FILE_ATTRIBUTE_REPARSE_POINT,
  FILE_CREATE,
  FILE_DIRECTORY_FILE,
  FILE_LIST_DIRECTORY,
  FILE_NON_DIRECTORY_FILE,
  FILE_OPEN_REPARSE_POINT,
  FILE_TYPE_DISK,
  STATUS_ACCESS_DENIED,
  STATUS_FILE_IS_A_DIRECTORY,
  STATUS_NO_MORE_FILES,
  STATUS_NOT_SUPPORTED,
  STATUS_OBJECT_NAME_COLLISION,
  STATUS_OBJECT_NAME_NOT_FOUND,
  STATUS_REPARSE_POINT_ENCOUNTERED,
  STATUS_SUCCESS,
  type WindowsNtApi,
} from "../../../../src/bot/persona/storage/PersonaWindowsNt.ts";

interface SimNode {
  readonly ino: bigint;
  readonly dev: bigint;
  fileAttributes: number;
  fileType: number;
  content: Buffer;
  reportedSize?: bigint;
  readonly children?: Map<string, SimNode>;
  nlink: bigint;
  denyList?: boolean;
  denyCreate?: boolean;
  readonly reparseTarget?: SimNode;
  readonly externalMarker?: string;
}

interface OpenHandle {
  readonly node: SimNode;
  readonly parent?: SimNode | undefined;
  readonly entryKey?: string | undefined;
  readOffset: number;
  dirCursor: number;
}

function createVirtualWindowsNt(
  options: {
    readonly legacyDeleteFallback?: boolean;
  } = {},
) {
  let nextIno = 100n;
  let nextHandle = 0x100n;
  const openHandles = new Map<bigint, OpenHandle>();
  const externalTouches: Array<string> = [];

  const makeDir = (attrs = FILE_ATTRIBUTE_DIRECTORY, extra: Partial<SimNode> = {}): SimNode => ({
    ino: nextIno++,
    dev: 0x1234abcdn,
    fileAttributes: attrs,
    fileType: FILE_TYPE_DISK,
    content: Buffer.alloc(0),
    children: new Map(),
    nlink: 1n,
    ...extra,
  });

  const makeFile = (
    content: string | Buffer,
    attrs = FILE_ATTRIBUTE_NORMAL,
    extra: Partial<SimNode> = {},
  ): SimNode => ({
    ino: nextIno++,
    dev: 0x1234abcdn,
    fileAttributes: attrs,
    fileType: FILE_TYPE_DISK,
    content: typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content),
    nlink: 1n,
    ...extra,
  });

  const rootC = makeDir(FILE_ATTRIBUTE_DIRECTORY, { denyList: true, denyCreate: true });
  const users = makeDir(FILE_ATTRIBUTE_DIRECTORY, { denyList: true, denyCreate: true });
  const alice = makeDir();
  const exodus = makeDir();
  const userdata = makeDir();
  const outside = makeDir(FILE_ATTRIBUTE_DIRECTORY, { externalMarker: "outside" });
  const outsideFile = makeFile("outside secret", FILE_ATTRIBUTE_NORMAL, {
    externalMarker: "outside-file",
  });
  outside.children!.set("external-file", outsideFile);

  rootC.children!.set("users", users);
  rootC.children!.set("outside", outside);
  users.children!.set("alice", alice);
  alice.children!.set(".exodus", exodus);
  exodus.children!.set("userdata", userdata);

  const keyOf = (name: string) => name.toLowerCase();
  const allocHandle = (state: OpenHandle): bigint => {
    const h = nextHandle;
    nextHandle += 4n;
    openHandles.set(h, state);
    return h;
  };

  const api: WindowsNtApi = {
    createFile(input) {
      if (input.rootHandle === 0n) {
        if (input.name.toUpperCase() !== "\\??\\C:\\") {
          return { status: STATUS_OBJECT_NAME_NOT_FOUND, handle: 0n };
        }
        if (rootC.denyList && (input.desiredAccess & FILE_LIST_DIRECTORY) !== 0) {
          return { status: STATUS_ACCESS_DENIED, handle: 0n };
        }
        return {
          status: STATUS_SUCCESS,
          handle: allocHandle({ node: rootC, readOffset: 0, dirCursor: 0 }),
        };
      }
      const parentState = openHandles.get(input.rootHandle);
      if (!parentState) return { status: STATUS_OBJECT_NAME_NOT_FOUND, handle: 0n };
      const parent = parentState.node;
      if (input.name === "") {
        return {
          status: STATUS_SUCCESS,
          handle: allocHandle({
            node: parent,
            parent: parentState.parent,
            entryKey: parentState.entryKey,
            readOffset: 0,
            dirCursor: 0,
          }),
        };
      }
      const key = keyOf(input.name);
      const existing = parent.children?.get(key);
      if (input.createDisposition === FILE_CREATE) {
        if (parent.denyCreate) return { status: STATUS_ACCESS_DENIED, handle: 0n };
        if (existing) return { status: STATUS_OBJECT_NAME_COLLISION, handle: 0n };
        const created =
          (input.createOptions & FILE_DIRECTORY_FILE) !== 0 ? makeDir() : makeFile("");
        parent.children!.set(key, created);
        return {
          status: STATUS_SUCCESS,
          handle: allocHandle({
            node: created,
            parent,
            entryKey: key,
            readOffset: 0,
            dirCursor: 0,
          }),
        };
      }
      if (!existing) return { status: STATUS_OBJECT_NAME_NOT_FOUND, handle: 0n };
      if (existing.externalMarker) externalTouches.push(existing.externalMarker);
      if (
        (existing.fileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) !== 0 &&
        (input.createOptions & FILE_OPEN_REPARSE_POINT) === 0
      ) {
        return { status: STATUS_REPARSE_POINT_ENCOUNTERED, handle: 0n };
      }
      if (
        (input.createOptions & FILE_NON_DIRECTORY_FILE) !== 0 &&
        (existing.fileAttributes & FILE_ATTRIBUTE_DIRECTORY) !== 0
      ) {
        return { status: STATUS_FILE_IS_A_DIRECTORY, handle: 0n };
      }
      if (existing.denyList && (input.desiredAccess & FILE_LIST_DIRECTORY) !== 0) {
        return { status: STATUS_ACCESS_DENIED, handle: 0n };
      }
      return {
        status: STATUS_SUCCESS,
        handle: allocHandle({ node: existing, parent, entryKey: key, readOffset: 0, dirCursor: 0 }),
      };
    },

    closeHandle(handle) {
      openHandles.delete(handle);
    },

    getFileType(handle) {
      return openHandles.get(handle)?.node.fileType ?? 0;
    },

    getFileInfo(handle) {
      const node = openHandles.get(handle)?.node;
      if (!node) return undefined;
      return {
        fileAttributes: node.fileAttributes,
        dev: node.dev,
        size: node.reportedSize ?? BigInt(node.content.byteLength),
        nlink: node.nlink,
        ino: node.ino,
      };
    },

    readFileChunk(handle, maxBytes) {
      const state = openHandles.get(handle);
      if (!state) return { status: STATUS_OBJECT_NAME_NOT_FOUND, bytes: Buffer.alloc(0) };
      if (state.node.externalMarker) externalTouches.push(state.node.externalMarker);
      const remaining = state.node.content.byteLength - state.readOffset;
      if (remaining <= 0) return { status: STATUS_SUCCESS, bytes: Buffer.alloc(0) };
      const take = Math.min(remaining, maxBytes);
      const bytes = Buffer.from(
        state.node.content.subarray(state.readOffset, state.readOffset + take),
      );
      state.readOffset += take;
      return { status: STATUS_SUCCESS, bytes };
    },

    writeFile(handle, content) {
      const state = openHandles.get(handle);
      if (!state) return STATUS_OBJECT_NAME_NOT_FOUND;
      state.node.content = Buffer.concat([state.node.content, Buffer.from(content)]);
      return STATUS_SUCCESS;
    },

    flushFile(handle) {
      return openHandles.has(handle) ? STATUS_SUCCESS : STATUS_OBJECT_NAME_NOT_FOUND;
    },

    linkFile(sourceHandle, destDirHandle, targetName) {
      const source = openHandles.get(sourceHandle);
      const dest = openHandles.get(destDirHandle);
      if (!source || !dest || !dest.node.children) return STATUS_OBJECT_NAME_NOT_FOUND;
      const key = keyOf(targetName);
      if (dest.node.children.has(key)) return STATUS_OBJECT_NAME_COLLISION;
      dest.node.children.set(key, source.node);
      source.node.nlink += 1n;
      return STATUS_SUCCESS;
    },

    setDispositionEx(handle, _flags) {
      if (options.legacyDeleteFallback) return STATUS_NOT_SUPPORTED;
      const state = openHandles.get(handle);
      if (!state?.parent?.children || !state.entryKey) return STATUS_OBJECT_NAME_NOT_FOUND;
      if (state.parent.children.get(state.entryKey) === state.node) {
        state.parent.children.delete(state.entryKey);
        state.node.nlink -= 1n;
      }
      return STATUS_SUCCESS;
    },

    setDisposition(handle, deleteFile) {
      const state = openHandles.get(handle);
      if (!state?.parent?.children || !state.entryKey) return STATUS_OBJECT_NAME_NOT_FOUND;
      if ((state.node.fileAttributes & FILE_ATTRIBUTE_READONLY) !== 0) return STATUS_ACCESS_DENIED;
      if (deleteFile && state.parent.children.get(state.entryKey) === state.node) {
        state.parent.children.delete(state.entryKey);
        state.node.nlink -= 1n;
      }
      return STATUS_SUCCESS;
    },

    clearReadonlyAttribute(handle, currentAttributes) {
      const state = openHandles.get(handle);
      if (!state) return STATUS_OBJECT_NAME_NOT_FOUND;
      state.node.fileAttributes =
        currentAttributes & ~FILE_ATTRIBUTE_READONLY || FILE_ATTRIBUTE_NORMAL;
      return STATUS_SUCCESS;
    },

    queryDirectory(handle, restartScan) {
      const state = openHandles.get(handle);
      if (!state?.node.children) return { status: STATUS_NO_MORE_FILES, entries: [] };
      if (restartScan) state.dirCursor = 0;
      const all = [...state.node.children.entries()];
      if (state.dirCursor >= all.length) return { status: STATUS_NO_MORE_FILES, entries: [] };
      const batch = all.slice(state.dirCursor, state.dirCursor + 2).map(([name, node]) => ({
        name,
        fileAttributes: node.fileAttributes,
      }));
      state.dirCursor += batch.length;
      return { status: STATUS_SUCCESS, entries: batch };
    },
  };

  return {
    api,
    openHandles,
    externalTouches,
    userdata,
    outside,
    outsideFile,
    makeDir,
    makeFile,
    makeJunction: (target: SimNode): SimNode => ({
      ino: nextIno++,
      dev: 0x1234abcdn,
      fileAttributes: FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT,
      fileType: FILE_TYPE_DISK,
      content: Buffer.alloc(0),
      nlink: 1n,
      reparseTarget: target,
    }),
    makeFileSymlink: (target: SimNode): SimNode => ({
      ino: nextIno++,
      dev: 0x1234abcdn,
      fileAttributes: FILE_ATTRIBUTE_REPARSE_POINT,
      fileType: FILE_TYPE_DISK,
      content: Buffer.alloc(0),
      nlink: 1n,
      reparseTarget: target,
    }),
  };
}

const winContext = (path: Path.Path, root = "C:\\Users\\Alice\\.exodus\\userdata\\persona") =>
  ({
    path,
    root,
    // This synthetic NT ABI is x64, independent of the native test runner.
    architecture: "x64",
  }) satisfies PersonaFileContext;

describe("Windows NT binary codecs", () => {
  it("encodes 64-bit OBJECT_ATTRIBUTES + UNICODE_STRING + UTF-16LE name at exact offsets", () => {
    const base = 0x000001e4a2b30000n;
    const root = 0x240n;
    const block = encodeObjectAttributesBlock(base, root, "about_me", 0x40);
    expect(block.readUInt32LE(0)).toBe(48);
    expect(block.readBigUInt64LE(8)).toBe(root);
    expect(block.readBigUInt64LE(16)).toBe(base + 48n);
    expect(block.readUInt32LE(24)).toBe(0x40);
    expect(block.readUInt16LE(48)).toBe(16);
    expect(block.readUInt16LE(50)).toBe(18);
    expect(block.readBigUInt64LE(56)).toBe(base + 64n);
    expect(block.subarray(64, 80).toString("utf16le")).toBe("about_me");
    expect(block.readUInt16LE(80)).toBe(0);
  });

  it("decodes BY_HANDLE_FILE_INFORMATION and encodes FILE_LINK_INFORMATION + FILE_BASIC_INFORMATION", () => {
    const raw = Buffer.alloc(52);
    raw.writeUInt32LE(FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_READONLY, 0);
    raw.writeUInt32LE(0xfeedface, 28);
    raw.writeUInt32LE(0x00000002, 32);
    raw.writeUInt32LE(0x00000010, 36);
    raw.writeUInt32LE(2, 40);
    raw.writeUInt32LE(0x00000005, 44);
    raw.writeUInt32LE(0x00000007, 48);
    expect(decodeByHandleFileInfo(raw)).toEqual({
      fileAttributes: FILE_ATTRIBUTE_NORMAL | FILE_ATTRIBUTE_READONLY,
      dev: 0xfeedfacen,
      size: 0x0000000200000010n,
      nlink: 2n,
      ino: 0x0000000500000007n,
    });

    const link = encodeFileLinkInfo(0x440n, "abc");
    expect(link.byteLength).toBe(26);
    expect(link.readUInt8(0)).toBe(0);
    expect(link.readBigUInt64LE(8)).toBe(0x440n);
    expect(link.readUInt32LE(16)).toBe(6);
    expect(link.subarray(20, 26).toString("utf16le")).toBe("abc");

    const basic = encodeClearReadonlyBasicInfo(FILE_ATTRIBUTE_READONLY);
    expect(basic.byteLength).toBe(40);
    expect(basic.readUInt32LE(32)).toBe(FILE_ATTRIBUTE_NORMAL);
  });

  it("decodes FILE_DIRECTORY_INFORMATION batches, skips dot entries, and rejects corrupt offsets", () => {
    const record = (name: string, attrs: number, hasNext: boolean) => {
      const nameBytes = Buffer.from(name, "utf16le");
      const rawSize = 64 + nameBytes.byteLength;
      const aligned = Math.ceil(rawSize / 8) * 8;
      const buf = Buffer.alloc(aligned);
      buf.writeUInt32LE(hasNext ? aligned : 0, 0);
      buf.writeUInt32LE(attrs, 56);
      buf.writeUInt32LE(nameBytes.byteLength, 60);
      nameBytes.copy(buf, 64);
      return buf;
    };
    const combined = Buffer.concat([
      record(".", FILE_ATTRIBUTE_DIRECTORY, true),
      record("..", FILE_ATTRIBUTE_DIRECTORY, true),
      record("bot", FILE_ATTRIBUTE_DIRECTORY, true),
      record("link", FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT, false),
    ]);
    expect(decodeDirectoryEntries(combined, combined.byteLength)).toEqual([
      { name: "bot", fileAttributes: FILE_ATTRIBUTE_DIRECTORY },
      { name: "link", fileAttributes: FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT },
    ]);

    const corrupt = Buffer.alloc(72);
    corrupt.writeUInt32LE(16, 0);
    corrupt.writeUInt32LE(2, 60);
    expect(() => decodeDirectoryEntries(corrupt, corrupt.byteLength)).toThrow();
  });
});

describe("parseWindowsPersonaRoot", () => {
  it("parses drive, extended drive, UNC, and extended UNC roots into NT anchors and safe segments", () => {
    expect(parseWindowsPersonaRoot("c:/Users/Alice/.exodus/userdata/persona/")).toEqual({
      ntAnchor: "\\??\\C:\\",
      segments: ["Users", "Alice", ".exodus", "userdata", "persona"],
    });
    expect(parseWindowsPersonaRoot("\\\\?\\D:\\Exodus\\persona")).toEqual({
      ntAnchor: "\\??\\D:\\",
      segments: ["Exodus", "persona"],
    });
    expect(parseWindowsPersonaRoot("\\\\fileserver\\share\\exodus\\persona")).toEqual({
      ntAnchor: "\\??\\UNC\\fileserver\\share\\",
      segments: ["exodus", "persona"],
    });
    expect(parseWindowsPersonaRoot("\\\\?\\UNC\\fileserver\\share\\persona")).toEqual({
      ntAnchor: "\\??\\UNC\\fileserver\\share\\",
      segments: ["persona"],
    });
    expect(parseWindowsPersonaRoot("C:\\")).toEqual({
      ntAnchor: "\\??\\C:\\",
      segments: [],
    });
  });

  it("rejects device paths, relative paths, verbatim traversal, NUL bytes, and alternate data streams", () => {
    for (const unsafe of [
      "relative\\persona",
      "C:relative\\persona",
      "\\\\.\\PhysicalDrive0\\persona",
      "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\persona",
      "\\\\?\\C:\\Users\\..\\persona",
      "\\\\?\\C:\\Users\\\\persona",
      "C:\\Users\\Alice\\persona:ads",
      "C:\\Users\\Alice\\per\0sona",
    ]) {
      expect(() => parseWindowsPersonaRoot(unsafe)).toThrow(UnsafePersonaPath);
    }
  });
});

describe("Windows handle-relative persona storage isolation", () => {
  it.effect(
    "creates, writes, hard-links, reads, and cleans up through restricted ancestors without leaking handles",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const vm = createVirtualWindowsNt();
        const content = Buffer.from("Windows persona content", "utf8");
        const digest = sha256Hex(content);

        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["user", "about_me"],
            true,
            async (dir) => {
              await dir.writeExclusiveFile(".persona-tmp-1", content);
              const identity = await dir.hardLinkTo(".persona-tmp-1", dir, digest);
              expect(identity.ino).toBeGreaterThan(0n);
              await expect(dir.hardLinkTo(".persona-tmp-1", dir, digest)).rejects.toSatisfy(
                (err: unknown) => hasCode(err, "EEXIST"),
              );
              await dir.unlinkChild(".persona-tmp-1");
              const readBack = await dir.readRegularFile(digest, 1024);
              expect(readBack ? new TextDecoder().decode(readBack) : undefined).toBe(
                "Windows persona content",
              );
            },
            vm.api,
          ),
        );

        expect(vm.openHandles.size).toBe(0);
        expect(vm.externalTouches).toEqual([]);
      }).pipe(Effect.provide(NodePathLayer.layer)),
  );

  it.effect(
    "rejects NTFS junctions, file symlinks, non-disk devices, and oversized sparse files",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const vm = createVirtualWindowsNt();
        const persona = vm.makeDir();
        const userDir = vm.makeDir();
        const aboutMe = vm.makeDir();
        vm.userdata.children!.set("persona", persona);
        persona.children!.set("user", vm.makeJunction(vm.outside));

        yield* Effect.promise(() =>
          expect(
            withinWindowsPersonaDirectories(
              winContext(path),
              ["user", "about_me"],
              true,
              async () => undefined,
              vm.api,
            ),
          ).rejects.toSatisfy(isUnsafePath),
        );
        expect(vm.externalTouches).toEqual([]);
        expect(vm.openHandles.size).toBe(0);

        persona.children!.set("user", userDir);
        userDir.children!.set("about_me", aboutMe);
        aboutMe.children!.set("a".repeat(64), vm.makeFileSymlink(vm.outsideFile));
        aboutMe.children!.set("b".repeat(64), vm.makeJunction(vm.outside));
        aboutMe.children!.set(
          "c".repeat(64),
          vm.makeFile("pipe", FILE_ATTRIBUTE_NORMAL, { fileType: 3 }),
        );
        aboutMe.children!.set("d".repeat(64), vm.makeFile("device", FILE_ATTRIBUTE_DEVICE));
        aboutMe.children!.set(
          "e".repeat(64),
          vm.makeFile("small", FILE_ATTRIBUTE_NORMAL, { reportedSize: BigInt(2 ** 31) }),
        );

        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["user", "about_me"],
            false,
            async (dir) => {
              for (const bad of ["a", "b", "c", "d"]) {
                await expect(dir.readRegularFile(bad.repeat(64), 1024)).rejects.toSatisfy(
                  isUnsafePath,
                );
              }
              expect(await dir.readRegularFile("e".repeat(64), 1024)).toBeUndefined();
            },
            vm.api,
          ),
        );

        expect(vm.externalTouches).toEqual([]);
        expect(vm.openHandles.size).toBe(0);
      }).pipe(Effect.provide(NodePathLayer.layer)),
  );

  it.effect(
    "unlinks planted NTFS junctions during GC without entering or modifying the external target",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const vm = createVirtualWindowsNt();
        const persona = vm.makeDir();
        const botDir = vm.makeDir();
        const realSubdir = vm.makeDir();
        vm.userdata.children!.set("persona", persona);
        persona.children!.set("bot", botDir);
        botDir.children!.set("external", vm.makeJunction(vm.outside));
        botDir.children!.set("real-bot", realSubdir);

        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["bot"],
            false,
            async (dir) => {
              const entries = await dir.listEntries();
              expect(entries).toEqual([
                { name: "external", isRealDirectory: false },
                { name: "real-bot", isRealDirectory: true },
              ]);
              await expect(dir.unlinkChild("real-bot")).rejects.toSatisfy((err: unknown) =>
                hasCode(err, "EISDIR"),
              );
              await dir.unlinkChild("external");
              expect(botDir.children!.has("external")).toBe(false);
              expect(vm.outside.children!.get("external-file")?.content.toString("utf8")).toBe(
                "outside secret",
              );
            },
            vm.api,
          ),
        );

        expect(vm.externalTouches).toEqual([]);
        expect(vm.openHandles.size).toBe(0);
      }).pipe(Effect.provide(NodePathLayer.layer)),
  );

  it.effect(
    "stays pinned to the original directory handle when an attacker swaps the path with a junction mid-operation",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const vm = createVirtualWindowsNt();
        const persona = vm.makeDir();
        const userDir = vm.makeDir();
        vm.userdata.children!.set("persona", persona);
        persona.children!.set("user", userDir);

        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["user"],
            false,
            async (pinnedUser) => {
              // Concurrent TOCTOU attack swaps persona\user to a junction pointing outside.
              persona.children!.set("user", vm.makeJunction(vm.outside));
              const body = Buffer.from("pinned write", "utf8");
              await pinnedUser.writeExclusiveFile("stay-inside", body);
              expect(userDir.children!.has("stay-inside")).toBe(true);
              expect(vm.outside.children!.has("stay-inside")).toBe(false);
            },
            vm.api,
          ),
        );

        expect(vm.externalTouches).toEqual([]);
        expect(vm.openHandles.size).toBe(0);
      }).pipe(Effect.provide(NodePathLayer.layer)),
  );

  it.effect(
    "verifies digest, identity, and nlink===2 before rollback unlink and supports legacy readonly fallback",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const vm = createVirtualWindowsNt({ legacyDeleteFallback: true });
        const persona = vm.makeDir();
        const stagedRoot = vm.makeDir();
        const content = Buffer.from("staged persona", "utf8");
        const digest = sha256Hex(content);
        const stagedFile = vm.makeFile(content, FILE_ATTRIBUTE_READONLY);
        vm.userdata.children!.set("persona", persona);
        vm.userdata.children!.set("staged", stagedRoot);
        stagedRoot.children!.set(digest, stagedFile);

        const matches = (bytes: Uint8Array | undefined, expected: string): bytes is Uint8Array =>
          bytes !== undefined && sha256Hex(bytes) === expected;

        const identity = yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path, "C:\\Users\\Alice\\.exodus\\userdata\\staged"),
            [],
            false,
            (src) =>
              withinWindowsPersonaDirectories(
                winContext(path),
                ["user", "about_me"],
                true,
                (dst) => src.hardLinkTo(digest, dst, digest),
                vm.api,
              ),
            vm.api,
          ),
        );

        // Extra link (nlink === 3) prevents rollback deletion.
        stagedRoot.children!.set("extra-ref", stagedFile);
        stagedFile.nlink += 1n;
        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["user", "about_me"],
            false,
            (dst) =>
              dst.unlinkIfUnreferencedStaged(digest, {
                digest,
                dev: identity.dev,
                ino: identity.ino,
                maxBytes: 1024,
                matchesDigest: matches,
              }),
            vm.api,
          ),
        );
        expect(
          persona.children!.get("user")!.children!.get("about_me")!.children!.has(digest),
        ).toBe(true);

        // Drop extra link so nlink === 2; fallback clears READONLY via handle reopen and deletes target.
        stagedRoot.children!.delete("extra-ref");
        stagedFile.nlink -= 1n;
        yield* Effect.promise(() =>
          withinWindowsPersonaDirectories(
            winContext(path),
            ["user", "about_me"],
            false,
            (dst) =>
              dst.unlinkIfUnreferencedStaged(digest, {
                digest,
                dev: identity.dev,
                ino: identity.ino,
                maxBytes: 1024,
                matchesDigest: matches,
              }),
            vm.api,
          ),
        );
        expect(
          persona.children!.get("user")!.children!.get("about_me")!.children!.has(digest),
        ).toBe(false);
        expect(stagedFile.nlink).toBe(1n);
        expect(vm.openHandles.size).toBe(0);
      }).pipe(Effect.provide(NodePathLayer.layer)),
  );
});
