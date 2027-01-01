import { MANAGED_SEARCH_EXTENSION_SOURCE } from "./managedSearchExtensionSource.ts";
import { MANAGED_WRITE_EXTENSION_SOURCE } from "./managedWriteExtensionSource.ts";

// Installed with the Pi extension, which cannot import Exodus packages.
export const MANAGED_FILESYSTEM_EXTENSION_SOURCE =
  String.raw`
type NativeFileHandle = Awaited<ReturnType<typeof NodeFSP.open>>;

type FileIntent = { toolCallId: string; inputSha256: string; resourceId: string };
type AuthorizeWrite = (path: string, tool: "write" | "edit",
  file?: FileIntent & { phase: "open" | "verify" }, signal?: AbortSignal) => Promise<void>;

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
async function readVerifiedHandleAll(file: NativeFileHandle, maxBytes = Infinity, signal?: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let position = 0;
  for (;;) {
    signal?.throwIfAborted();
    const chunk = Buffer.allocUnsafe(65_536);
    const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    if (position + bytesRead > maxBytes) throw new Error("Document exceeds the 16 MiB input limit.");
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
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
) {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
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
  ) {
    const roots = protectedPathRoots(cwd);
    const visible = new Map<string, { isDirectory(): boolean }>();
    for (const dirent of dirents) {
      const name = dirent.name;
      if (!name || name === "." || name === "..") continue;
      const childPath = NodePath.join(canonicalDir, name);
      try {
        const childCanonical = assertAllowedNativePath(childPath, cwd, "ls", allowedSkills, roots);
        const scope = projectScope?.getStore();
        if (scope?.personalRead && (
          isExcludedPersonalReadRelativePath(NodePath.relative(scope.root, childPath)) ||
          isExcludedPersonalReadRelativePath(NodePath.relative(scope.root, childCanonical))
        )) continue;
        const entry = dirent.isFile() || dirent.isDirectory()
          ? dirent
          : NodeFS.lstatSync(childCanonical, { throwIfNoEntry: false });
        if (entry && (entry.isFile() || entry.isDirectory())) visible.set(name, entry);
      } catch {
        // Omit entries outside the allowed scope, in protected/system paths, or dangling links.
      }
    }
    return visible;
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
  ) {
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

  return {
    checked,
    assertScopeMatchesRoot,
    openVerifiedHandle,
    withVerifiedHandle,
    verifyOpenHandle,
    openReadableFile,
    captureEntrySnapshot,
    verifyEntrySnapshot,
    readVerifiedDirectory,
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
  const operations = managedFilesystemOperations(cwd, allowedSkills);
  const {
    checked,
    openReadableFile,
    captureEntrySnapshot,
    verifyEntrySnapshot,
    readVerifiedDirectory,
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
  // Native reads may be issued in parallel. Bound parser memory per Pi session without
  // queueing a previously authorized path. The Host separately caps attachment workers.
  let activeDocumentReads = 0;
  const withDocumentSlot = async <T>(run: () => Promise<T>): Promise<T> => {
    if (activeDocumentReads >= 2) throw new Error("Document readers are busy; retry after another read finishes.");
    activeDocumentReads++;
    try { return await run(); } finally { activeDocumentReads--; }
  };
  const HOST_DOCUMENT_WORKER = guard?.documentWorker;
  const baseRead = reader().tool;
  if (allows("read")) registerNative(pi, {
    ...baseRead,
    ...(HOST_DOCUMENT_WORKER ? {
      description: baseRead.description + " Office documents are read locally. XLSX returns sheets and rows; use sheet, offset (row), limit, and column for more.",
      parameters: Type.Unsafe({
        ...baseRead.parameters, properties: { ...baseRead.parameters.properties,
          sheet: { type: "string", maxLength: 128, description: "XLSX sheet name." },
          column: { type: "integer", minimum: 1, maximum: 512, description: "XLSX starting column (1-based)." },
        },
      }),
    } : {}),
    async execute(...args: Parameters<typeof baseRead.execute>) {
      const [, input, signal] = args;
      const { sheet, column } = input as typeof input & { sheet?: string; column?: number };
      const attachment = turnAttachmentId("read", input);
      if (attachment) {
        const reply = await guard!.resource({ action: "filesystem", tool: "read",
          document: { id: attachment, offset: input.offset, limit: input.limit, sheet, column },
        }, signal);
        if (typeof reply.page !== "string") throw new Error("This attachment is unavailable for the current turn.");
        return { content: [{ type: "text", text: reply.page }], details: {} };
      }
      const ext = NodePath.extname(input.path).toLowerCase();
      if (HOST_DOCUMENT_WORKER && /^\.(xls|xlsb|xlsm|doc|docm|ppt|pptm)$/.test(ext)) {
        throw new Error("Legacy binary and macro-enabled Office formats are not supported. Supply a macro-free XLSX, DOCX, PPTX or a CSV.");
      }
      if (HOST_DOCUMENT_WORKER && /^\.(xlsx|docx|pptx|odt|ods|odp|rtf|epub|ipynb)$/.test(ext)) {
        // The only file open is the same guarded, pinned handle used by ordinary read.
        // The parser receives bytes via stdin, never an input path/cwd or a shell command.
        return withDocumentSlot(async () => {
          const opened = await openReadableFile(resolveNativeInput(input.path, cwd), "read");
          let bytes: Buffer;
          try {
            const maxBytes = 16 * 1024 * 1024;
            if (opened.opened.size > maxBytes) throw new Error("Document exceeds the 16 MiB input limit.");
            bytes = await readVerifiedHandleAll(opened.handle, maxBytes, signal);
            const after = await opened.handle.stat({ bigint: true });
            if (after.mtimeNs !== opened.opened.mtimeNs || after.ctimeNs !== opened.opened.ctimeNs ||
                BigInt(bytes.length) !== after.size) throw new Error("Document changed during read; retry.");
          } finally { await opened.handle.close(); }
          if (sheet !== undefined && (typeof sheet !== "string" || sheet.length > 128)) {
            throw new Error("Invalid worksheet name.");
          }
          const query = JSON.stringify({ offset: input.offset, limit: input.limit, sheet, column });
          const { command, entrypoint } = HOST_DOCUMENT_WORKER;
          const text = await new Promise<string>((resolve, reject) => {
            const child = NodeChild.execFile(command, [
              ...(entrypoint ? [entrypoint] : []), "__read-document-page", ext, query,
            ], {
              cwd: NodePath.dirname(entrypoint ?? command), encoding: "utf8", windowsHide: true,
              timeout: 15_000, killSignal: "SIGKILL", maxBuffer: 40 * 1024, signal,
              env: { ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--max-old-space-size=192",
                ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
            }, (error, stdout) => error ?
              reject(new Error("Could not read the local document. Check the worksheet name, range and document limits.")) :
              resolve(stdout));
            // An early rejection/timeout can close the input pipe before all bytes are sent.
            child.stdin!.on("error", () => {}).end(bytes);
          });
          return { content: [{ type: "text" as const, text }], details: {} };
        });
      }
      const { tool, closePending } = reader();
      try {
        return await tool.execute(...args);
      } finally {
        await closePending();
      }
    },
  });

  registerManagedWriteTools(pi, allows, cwd, authorizeWrite, operations);

  const lister = () => {
    let pinnedDir: Awaited<ReturnType<typeof captureEntrySnapshot>> | undefined;
    let entries: Awaited<ReturnType<typeof readVerifiedDirectory>> | undefined;
    const tool = createLsToolDefinition(cwd, {
      operations: {
        exists: (path) => {
          const canonical = checked(path, "ls");
          const entry = NodeFS.lstatSync(canonical, { throwIfNoEntry: false });
          return entry !== undefined && !entry.isSymbolicLink();
        },
        async stat(path) {
          // Pi asks only for the directory suffix of a listed name. Reuse the
          // verified enumeration so a replacement cannot change that answer.
          if (entries && pinnedDir) {
            const entry = entries.get(NodePath.basename(path));
            if (!entry || !pathsEqual(NodePath.dirname(path), pinnedDir.path))
              throw new Error("Entry was not in the verified directory.");
            return entry;
          }
          const snapshot = await captureEntrySnapshot(path, "ls", false);
          if (snapshot.stat.isDirectory()) pinnedDir = { ...snapshot, requireDirectory: true };
          return snapshot.stat;
        },
        async readdir(path) {
          entries = await readVerifiedDirectory(path, pinnedDir);
          if (!pinnedDir) {
            pinnedDir = await captureEntrySnapshot(path, "ls", true);
          }
          return [...entries.keys()];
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
` +
  MANAGED_WRITE_EXTENSION_SOURCE +
  MANAGED_SEARCH_EXTENSION_SOURCE;
