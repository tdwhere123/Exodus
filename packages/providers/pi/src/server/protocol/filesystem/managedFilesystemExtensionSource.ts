import { MANAGED_SEARCH_EXTENSION_SOURCE } from "./managedSearchExtensionSource.ts";

// Installed with the Pi extension, which cannot import Exodus packages.
export const MANAGED_FILESYSTEM_EXTENSION_SOURCE =
  String.raw`
type NativeFileHandle = Awaited<ReturnType<typeof NodeFSP.open>>;

type FileIntent = { toolCallId: string; inputSha256: string; resourceId: string };
type AuthorizeWrite = (path: string, tool: "write" | "edit",
  file?: FileIntent & { phase: "open" | "verify" }) => Promise<void>;

// Pi 1.12 exports only a path-based detector. On desktop a second open could
// inspect a replacement file. Keep its supported formats on the verified handle.
const IMAGE_SNIFF_BYTES = 4100;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function detectSupportedImageMimeTypeFromBuffer(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return buffer[3] === 0xf7 ? null : "image/jpeg";
  }
  if (
    buffer.length >= 16 &&
    PNG_SIGNATURE.every((byte, index) => buffer[index] === byte) &&
    buffer.readUInt32BE(8) === 13 &&
    buffer.toString("ascii", 12, 16) === "IHDR"
  ) {
    let offset = 8;
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const chunkType = buffer.toString("ascii", offset + 4, offset + 8);
      if (chunkType === "acTL") return null;
      if (chunkType === "IDAT") break;
      const next = offset + 12 + length;
      if (next <= offset || next > buffer.length) break;
      offset = next;
    }
    return "image/png";
  }
  if (buffer.length >= 6) {
    const gif = buffer.toString("ascii", 0, 6);
    if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  if (buffer.length >= 26 && buffer.toString("ascii", 0, 2) === "BM") {
    const fileSize = buffer.readUInt32LE(2);
    const pixelOffset = buffer.readUInt32LE(10);
    const dibSize = buffer.readUInt32LE(14);
    if (
      (fileSize === 0 || (fileSize >= 26 && pixelOffset < fileSize)) &&
      pixelOffset >= 14 + dibSize
    ) {
      const header = dibSize === 12
        ? { planes: buffer.readUInt16LE(22), bpp: buffer.readUInt16LE(24) }
        : dibSize >= 40 && dibSize <= 124 && buffer.length >= 30
          ? { planes: buffer.readUInt16LE(26), bpp: buffer.readUInt16LE(28) }
          : undefined;
      if (header && header.planes === 1 && [1, 4, 8, 16, 24, 32].includes(header.bpp)) {
        return "image/bmp";
      }
    }
  }
  return null;
}

async function detectImageMimeTypeFromHandle(file: NativeFileHandle): Promise<string | null> {
  const buffer = Buffer.alloc(IMAGE_SNIFF_BYTES);
  const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
  return detectSupportedImageMimeTypeFromBuffer(buffer.subarray(0, bytesRead));
}

// Read using explicit offsets from 0 so a preceding sniff read never shifts the
// file position on Windows handles.
async function readVerifiedHandleAll(file: NativeFileHandle): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let position = 0;
  for (;;) {
    const chunk = Buffer.allocUnsafe(65_536);
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    chunks.push(chunk.subarray(0, bytesRead));
    position += bytesRead;
  }
  return Buffer.concat(chunks);
}

function sameEntryIdentity(
  left: NodeFS.BigIntStats,
  right: NodeFS.BigIntStats,
  linux: boolean,
): boolean {
  if (left.dev !== right.dev || left.ino !== right.ino) return false;
  if (left.isDirectory() !== right.isDirectory() || left.isFile() !== right.isFile()) return false;
  if (!linux && left.birthtimeNs !== right.birthtimeNs) return false;
  return true;
}

function eisdirError(): NodeJS.ErrnoException {
  return Object.assign(new Error("EISDIR: illegal operation on a directory, read"), {
    code: "EISDIR",
  });
}

// Hash only the ordered effect. The host canonicalizes and checks the actual path separately.
function fileIntent(toolCallId: string, tool: string, input: { content?: unknown; edits?: unknown }) {
  if (!toolCallId || toolCallId.length > 512) return;
  const value = tool === "write" && typeof input.content === "string" ? input.content :
    tool === "edit" && Array.isArray(input.edits) ?
      input.edits.map(({ oldText, newText }) => [oldText, newText]) : undefined;
  if (value === undefined) return;
  return { toolCallId, resourceId: NodeCrypto.randomUUID(),
    inputSha256: NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex") };
}

function managedFilesystemOperations(
  cwd: string,
  authorizeWrite: AuthorizeWrite,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
) {
  const { O_RDONLY, O_WRONLY, O_CREAT, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  const linux = process.platform === "linux";
  const checked = (path: string, tool: string) =>
    assertAllowedNativePath(path, cwd, tool, allowedSkills);

  async function openVerifiedHandle(
    path: string,
    tool: string,
    flags: number,
    canonical = checked(path, tool),
    expectedSourcePath = path,
    requireRegularFile = false,
  ) {
    let pre: NodeFS.BigIntStats | undefined;
    if (!linux && flags === O_RDONLY) {
      pre = await NodeFSP.lstat(path, { bigint: true });
      if (pre.isSymbolicLink() || pre.ino === 0n) {
        throw new Error("Pi could not verify the opened filesystem path.");
      }
      if (requireRegularFile) {
        if (pre.isDirectory()) throw eisdirError();
        if (!pre.isFile()) throw new Error("Pi can only read regular files.");
      }
    }
    const handle = await NodeFSP.open(path, flags | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
    try {
      const anchor = linux ? "/proc/self/fd/" + handle.fd : canonical;
      const named = await NodeFSP.lstat(path, { bigint: true });
      const opened = await handle.stat({ bigint: true });
      if (requireRegularFile) {
        if (opened.isDirectory()) throw eisdirError();
        if (!opened.isFile()) throw new Error("Pi can only read regular files.");
      }
      if (
        named.isSymbolicLink() ||
        (!linux && opened.ino === 0n) ||
        !sameEntryIdentity(named, opened, linux) ||
        (pre !== undefined && !sameEntryIdentity(pre, opened, linux)) ||
        !pathsEqual(checked(anchor, tool), canonical) ||
        !pathsEqual(checked(path, tool), canonical) ||
        !pathsEqual(checked(expectedSourcePath, tool), canonical)
      ) {
        throw new Error("Pi could not verify the opened filesystem path.");
      }
      return { handle, anchor, canonical, opened };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async function withVerifiedHandle<T>(
    path: string,
    tool: string,
    flags: number,
    use: (
      handle: NativeFileHandle,
      anchor: string,
      canonical: string,
      opened: NodeFS.BigIntStats,
    ) => Promise<T>,
    canonical?: string,
    expectedSourcePath?: string,
  ): Promise<T> {
    const opened = await openVerifiedHandle(path, tool, flags, canonical, expectedSourcePath);
    try {
      return await use(opened.handle, opened.anchor, opened.canonical, opened.opened);
    } finally {
      await opened.handle.close();
    }
  }

  function openReadableFile(path: string, tool: "read" | "edit") {
    const canonical = checked(path, tool);
    return openVerifiedHandle(canonical, tool, O_RDONLY, canonical, path, true);
  }

  async function withReadableFile<T>(
    path: string,
    tool: "read" | "edit",
    use: (handle: NativeFileHandle, anchor: string) => Promise<T>,
  ): Promise<T> {
    const opened = await openReadableFile(path, tool);
    try {
      return await use(opened.handle, opened.anchor);
    } finally {
      await opened.handle.close();
    }
  }

  type EntrySnapshot = {
    path: string;
    canonical: string;
    stat: NodeFS.BigIntStats;
    tool: string;
    requireDirectory: boolean;
  };

  function assertScopeMatchesRoot(canonical: string, tool: string): void {
    const scope = projectScope?.getStore();
    if (!scope) return;
    if (
      scope.operation.tool !== tool ||
      !pathsEqual(scope.operation.path, canonical) ||
      !isWithin(scope.root, canonical)
    ) {
      throw new Error("Invalid project approval.");
    }
  }

  function filterAllowedDirectoryEntries(
    canonicalDir: string,
    dirents: ReadonlyArray<NodeFS.Dirent>,
  ): string[] {
    const visible: string[] = [];
    for (const dirent of dirents) {
      const name = dirent.name;
      if (!name || name === "." || name === "..") continue;
      const childPath = NodePath.join(canonicalDir, name);
      try {
        const childCanonical = checked(childPath, "ls");
        if (dirent.isSymbolicLink() || (!dirent.isFile() && !dirent.isDirectory())) {
          const target = NodeFS.lstatSync(childCanonical, { throwIfNoEntry: false });
          if (!target || target.isSymbolicLink()) continue;
        }
        visible.push(name);
      } catch {
        // Omit entries outside the allowed scope, in protected/system paths, or dangling links.
      }
    }
    return visible;
  }

  async function statVerifiedLsEntry(path: string) {
    const canonical = checked(path, "ls");
    const stat = await NodeFSP.lstat(canonical, { bigint: true });
    if (
      stat.isSymbolicLink() ||
      (!linux && stat.ino === 0n) ||
      !pathsEqual(checked(canonical, "ls"), canonical) ||
      !pathsEqual(checked(path, "ls"), canonical)
    ) {
      throw new Error("Pi could not verify the filesystem path.");
    }
    return { canonical, stat };
  }

  async function verifyEntrySnapshot(snapshot: EntrySnapshot): Promise<void> {
    assertScopeMatchesRoot(snapshot.canonical, snapshot.tool);
    const current = await NodeFSP.lstat(snapshot.canonical, { bigint: true });
    const validType = snapshot.requireDirectory
      ? current.isDirectory()
      : current.isDirectory() || current.isFile();
    if (
      current.isSymbolicLink() ||
      !validType ||
      (!linux && current.ino === 0n) ||
      !sameEntryIdentity(snapshot.stat, current, linux) ||
      !pathsEqual(checked(snapshot.canonical, snapshot.tool), snapshot.canonical) ||
      !pathsEqual(checked(snapshot.path, snapshot.tool), snapshot.canonical)
    ) {
      throw new Error(
        snapshot.requireDirectory
          ? "Pi could not verify the directory path."
          : "Pi could not verify the filesystem path.",
      );
    }
  }

  async function captureEntrySnapshot(
    sourcePath: string,
    tool: string,
    requireDirectory: boolean,
  ): Promise<EntrySnapshot> {
    const canonical = checked(sourcePath, tool);
    assertScopeMatchesRoot(canonical, tool);
    const stat = await NodeFSP.lstat(canonical, { bigint: true });
    if (stat.isSymbolicLink() || (!linux && stat.ino === 0n)) {
      throw new Error(
        requireDirectory
          ? "Pi could not verify the directory path."
          : "Pi could not verify the filesystem path.",
      );
    }
    if (requireDirectory) {
      if (!stat.isDirectory()) {
        throw Object.assign(new Error("ENOTDIR: not a directory: " + canonical), {
          code: "ENOTDIR",
        });
      }
    } else if (!stat.isDirectory() && !stat.isFile()) {
      throw new Error("Pi can only search regular files or directories.");
    }
    if (
      !pathsEqual(checked(canonical, tool), canonical) ||
      !pathsEqual(checked(sourcePath, tool), canonical)
    ) {
      throw new Error(
        requireDirectory
          ? "Pi could not verify the directory path."
          : "Pi could not verify the filesystem path.",
      );
    }
    return { path: sourcePath, canonical, stat, tool, requireDirectory };
  }

  async function verifyOpenHandle(
    handle: NativeFileHandle,
    anchor: string,
    canonical: string,
    expectedSourcePath: string,
    opened: NodeFS.BigIntStats,
    tool: string,
    requireDirectory: boolean,
  ): Promise<void> {
    assertScopeMatchesRoot(canonical, tool);
    const named = await NodeFSP.lstat(canonical, { bigint: true });
    const current = await handle.stat({ bigint: true });
    const validType = requireDirectory
      ? current.isDirectory()
      : current.isDirectory() || current.isFile();
    if (
      named.isSymbolicLink() ||
      !validType ||
      !sameEntryIdentity(named, current, linux) ||
      !sameEntryIdentity(opened, current, linux) ||
      !pathsEqual(checked(anchor, tool), canonical) ||
      !pathsEqual(checked(canonical, tool), canonical) ||
      !pathsEqual(checked(expectedSourcePath, tool), canonical)
    ) {
      throw new Error(
        requireDirectory
          ? "Pi could not verify the directory path."
          : "Pi could not verify the filesystem path.",
      );
    }
  }

  async function readVerifiedDirectory(
    path: string,
    pinned?: EntrySnapshot,
  ): Promise<string[]> {
    const canonical = checked(path, "ls");
    // Pi may stat children to label them. The permit covers listing only the named directory.
    assertScopeMatchesRoot(canonical, "ls");
    if (pinned) {
      if (!pathsEqual(pinned.canonical, canonical)) {
        throw new Error("Pi could not verify the directory path.");
      }
      await verifyEntrySnapshot(pinned);
    }
    if (linux) {
      return withVerifiedHandle(
        canonical,
        "ls",
        O_RDONLY | (O_DIRECTORY ?? 0),
        async (_directory, anchor, verified) => {
          const dirents = await NodeFSP.readdir(anchor, { withFileTypes: true });
          const visible = filterAllowedDirectoryEntries(verified, dirents);
          if (
            !pathsEqual(checked(anchor, "ls"), verified) ||
            !pathsEqual(checked(path, "ls"), verified)
          ) {
            throw new Error("Pi could not verify the directory path.");
          }
          if (pinned) await verifyEntrySnapshot(pinned);
          return visible;
        },
        canonical,
        path,
      );
    }
    // Windows cannot open directories via fs.open(O_DIRECTORY), and macOS lacks /proc/self/fd.
    // Verify canonical path, non-symlink status, and directory identity before and after readdir.
    const before = await captureEntrySnapshot(path, "ls", true);
    if (pinned !== undefined && !sameEntryIdentity(pinned.stat, before.stat, false)) {
      throw new Error("Pi could not verify the directory path.");
    }
    const dirents = await NodeFSP.readdir(canonical, { withFileTypes: true });
    const snapshot = pinned ?? before;
    await verifyEntrySnapshot(snapshot);
    const visible = filterAllowedDirectoryEntries(canonical, dirents);
    await verifyEntrySnapshot(snapshot);
    return visible;
  }

  async function writeFile(path: string, content: string, tool: "write" | "edit", intent?: FileIntent) {
    const canonical = checked(path, tool);
    await authorizeWrite(canonical, tool, intent && { ...intent, phase: "open" });
    await withVerifiedHandle(NodePath.dirname(canonical), tool, O_RDONLY | (O_DIRECTORY ?? 0),
      async (_parent, anchor) => {
        const target = NodePath.join(anchor, NodePath.basename(canonical));
        if (!pathsEqual(checked(target, tool), canonical)) throw new Error("Pi could not verify the write path.");
        await withVerifiedHandle(target, tool, O_WRONLY | (tool === "write" ? O_CREAT : 0), async (file, fileAnchor) => {
          // Recheck after opening the verified target, before truncation or content mutation.
          await authorizeWrite(canonical, tool, intent && { ...intent, phase: "verify" });
          if (!pathsEqual(checked(fileAnchor, tool), canonical) || !pathsEqual(checked(target, tool), canonical))
            throw new Error("Pi could not verify the admitted write path.");
          await file.truncate(0);
          await file.writeFile(content, "utf8");
        }, canonical);
      });
  }

  async function mkdir(path: string): Promise<void> {
    const canonical = checked(path, "write");
    const existing = NodeFS.lstatSync(canonical, { throwIfNoEntry: false });
    if (existing?.isDirectory()) return;
    if (existing) throw new Error("Pi could not verify the directory path.");
    await authorizeWrite(canonical, "write");
    const parent = NodePath.dirname(canonical);
    await mkdir(parent);
    await withVerifiedHandle(parent, "write", O_RDONLY | (O_DIRECTORY ?? 0), async (_parent, anchor) => {
      const child = NodePath.join(anchor, NodePath.basename(canonical));
      if (!pathsEqual(checked(child, "write"), canonical)) throw new Error("Pi could not verify the directory path.");
      await authorizeWrite(canonical, "write");
      if (!pathsEqual(checked(child, "write"), canonical)) throw new Error("Pi could not verify the admitted directory path.");
      try {
        await NodeFSP.mkdir(child);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!(await NodeFSP.lstat(child)).isDirectory()) throw error;
      }
    });
  }

  return {
    checked,
    assertScopeMatchesRoot,
    openVerifiedHandle,
    withVerifiedHandle,
    verifyOpenHandle,
    openReadableFile,
    withReadableFile,
    statVerifiedLsEntry,
    captureEntrySnapshot,
    verifyEntrySnapshot,
    readVerifiedDirectory,
    mkdir,
    writeFile,
  };
}

function registerManagedFilesystemTools(
  pi: ExtensionAPI,
  allows: (name: string) => boolean,
  authorizeWrite: AuthorizeWrite,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
) {
  const cwd = process.cwd();
  const linux = process.platform === "linux";
  const operations = managedFilesystemOperations(cwd, authorizeWrite, allowedSkills);
  const {
    checked,
    openReadableFile,
    withReadableFile,
    statVerifiedLsEntry,
    captureEntrySnapshot,
    verifyEntrySnapshot,
    readVerifiedDirectory,
    mkdir,
    writeFile,
  } = operations;

  const reader = () => {
    let pending:
      | {
          path: string;
          handle: NativeFileHandle;
          anchor: string;
          canonical: string;
          opened: NodeFS.BigIntStats;
        }
      | undefined;
    const closePending = async () => {
      const current = pending;
      pending = undefined;
      if (current) await current.handle.close().catch(() => undefined);
    };
    const claimVerifiedHandle = async (path: string) => {
      const current = pending;
      pending = undefined;
      if (current) {
        try {
          if (
            !pathsEqual(current.path, path) ||
            !pathsEqual(checked(path, "read"), current.canonical) ||
            !pathsEqual(checked(current.anchor, "read"), current.canonical)
          ) {
            throw new Error("Pi could not verify the opened filesystem path.");
          }
          const named = await NodeFSP.lstat(current.canonical, { bigint: true });
          if (named.isSymbolicLink() || !sameEntryIdentity(named, current.opened, linux)) {
            throw new Error("Pi could not verify the opened filesystem path.");
          }
          return current;
        } catch (error) {
          await current.handle.close().catch(() => undefined);
          throw error;
        }
      }
      return openReadableFile(path, "read");
    };
    const tool = createReadToolDefinition(cwd, {
      operations: {
        access: (path) => NodeFSP.access(checked(path, "read"), NodeFS.constants.R_OK),
        async detectImageMimeType(path) {
          await closePending();
          const opened = await openReadableFile(path, "read");
          try {
            const mime = linux
              ? await detectSupportedImageMimeTypeFromFile(opened.anchor)
              : await detectImageMimeTypeFromHandle(opened.handle);
            pending = { ...opened, path };
            return mime;
          } catch (error) {
            await opened.handle.close().catch(() => undefined);
            throw error;
          }
        },
        async readFile(path) {
          const opened = await claimVerifiedHandle(path);
          try {
            return await readVerifiedHandleAll(opened.handle);
          } finally {
            await opened.handle.close().catch(() => undefined);
          }
        },
        async *createReadStream(path, { signal }) {
          const opened = await claimVerifiedHandle(path);
          try {
            const stats = await opened.handle.stat();
            signal?.throwIfAborted();
            if (stats.isFile() && stats.size === 0) return;
            const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
            for await (const chunk of opened.handle.createReadStream({ start: 0, end, autoClose: false })) {
              signal?.throwIfAborted();
              yield chunk;
            }
          } finally {
            await opened.handle.close().catch(() => undefined);
          }
        },
      },
    });
    return { tool, closePending };
  };
  if (allows("read")) registerNative(pi, {
    ...reader().tool,
    async execute(...args: Parameters<ReturnType<typeof reader>["tool"]["execute"]>) {
      const { tool, closePending } = reader();
      try {
        return await tool.execute(...args);
      } finally {
        await closePending();
      }
    },
  });

  // Each invocation captures its own approved arguments, even when Pi runs tools concurrently.
  const writer = (intent?: FileIntent) => createWriteToolDefinition(cwd, {
    operations: { mkdir, writeFile: (path, content) => writeFile(path, content, "write", intent) },
  });
  const editor = (intent?: FileIntent) => createEditToolDefinition(cwd, {
    operations: {
      access: (path) => NodeFSP.access(checked(path, "edit"), NodeFS.constants.R_OK | NodeFS.constants.W_OK),
      readFile: (path) => withReadableFile(path, "edit", (file) => readVerifiedHandleAll(file)),
      writeFile: (path, content) => writeFile(path, content, "edit", intent),
    },
  });
  if (allows("write")) registerNative(pi, {
    ...writer(),
    execute(...args: Parameters<ReturnType<typeof writer>["execute"]>) {
      return writer(fileIntent(args[0], "write", args[1])).execute(...args);
    },
  });
  if (allows("edit")) registerNative(pi, {
    ...editor(),
    execute(...args: Parameters<ReturnType<typeof editor>["execute"]>) {
      return editor(fileIntent(args[0], "edit", args[1])).execute(...args);
    },
  });

  const lister = () => {
    let pinnedDir:
      | {
          path: string;
          canonical: string;
          stat: NodeFS.BigIntStats;
          tool: string;
          requireDirectory: boolean;
        }
      | undefined;
    const tool = createLsToolDefinition(cwd, {
      operations: {
        exists: (path) => {
          const canonical = checked(path, "ls");
          const entry = NodeFS.lstatSync(canonical, { throwIfNoEntry: false });
          return entry !== undefined && !entry.isSymbolicLink();
        },
        async stat(path) {
          if (pinnedDir) await verifyEntrySnapshot(pinnedDir);
          const { canonical, stat } = await statVerifiedLsEntry(path);
          if (!pinnedDir && stat.isDirectory()) {
            pinnedDir = { path, canonical, stat, tool: "ls", requireDirectory: true };
          }
          return stat;
        },
        async readdir(path) {
          const entries = await readVerifiedDirectory(path, pinnedDir);
          if (!pinnedDir) {
            pinnedDir = await captureEntrySnapshot(path, "ls", true);
          }
          return entries;
        },
      },
    });
    return {
      tool,
      verifyPinned: async () => {
        if (pinnedDir) await verifyEntrySnapshot(pinnedDir);
      },
    };
  };
  if (allows("ls")) registerNative(pi, {
    ...lister().tool,
    async execute(...args: Parameters<ReturnType<typeof lister>["tool"]["execute"]>) {
      const { tool, verifyPinned } = lister();
      const result = await tool.execute(...args);
      await verifyPinned();
      return result;
    },
  });

  registerManagedSearchTools(pi, allows, cwd, operations);
}
` + MANAGED_SEARCH_EXTENSION_SOURCE;
