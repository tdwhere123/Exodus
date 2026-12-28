// Installed with the Pi extension, which cannot import Exodus packages.
export const MANAGED_FILESYSTEM_EXTENSION_SOURCE = String.raw`
type NativeFileHandle = Awaited<ReturnType<typeof NodeFSP.open>>;

type FileIntent = { toolCallId: string; inputSha256: string; resourceId: string };
type AuthorizeWrite = (path: string, tool: "write" | "edit",
  file?: FileIntent & { phase: "open" | "verify" }) => Promise<void>;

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
  ) {
    const handle = await NodeFSP.open(path, flags | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0));
    try {
      const anchor = linux ? "/proc/self/fd/" + handle.fd : canonical;
      const named = await NodeFSP.lstat(path, { bigint: true });
      const opened = await handle.stat({ bigint: true });
      if (named.isSymbolicLink() || named.ino !== opened.ino || named.dev !== opened.dev ||
          checked(anchor, tool) !== canonical || checked(path, tool) !== canonical) {
        throw new Error("Pi could not verify the opened filesystem path.");
      }
      return { handle, anchor, canonical };
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  async function withVerifiedHandle<T>(
    path: string,
    tool: string,
    flags: number,
    use: (handle: NativeFileHandle, anchor: string, canonical: string) => Promise<T>,
    canonical?: string,
  ): Promise<T> {
    const opened = await openVerifiedHandle(path, tool, flags, canonical);
    try {
      return await use(opened.handle, opened.anchor, opened.canonical);
    } finally {
      await opened.handle.close();
    }
  }

  function withReadableFile<T>(
    path: string,
    tool: "read" | "edit",
    use: (handle: NativeFileHandle, anchor: string) => Promise<T>,
  ) {
    return withVerifiedHandle(checked(path, tool), tool, O_RDONLY, use);
  }

  async function writeFile(path: string, content: string, tool: "write" | "edit", intent?: FileIntent) {
    const canonical = checked(path, tool);
    await authorizeWrite(canonical, tool, intent && { ...intent, phase: "open" });
    await withVerifiedHandle(NodePath.dirname(canonical), tool, O_RDONLY | (O_DIRECTORY ?? 0),
      async (_parent, anchor) => {
        const target = NodePath.join(anchor, NodePath.basename(canonical));
        if (checked(target, tool) !== canonical) throw new Error("Pi could not verify the write path.");
        await withVerifiedHandle(target, tool, O_WRONLY | (tool === "write" ? O_CREAT : 0), async (file, fileAnchor) => {
          // Recheck after opening the verified target, before truncation or content mutation.
          await authorizeWrite(canonical, tool, intent && { ...intent, phase: "verify" });
          if (checked(fileAnchor, tool) !== canonical || checked(target, tool) !== canonical)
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
      if (checked(child, "write") !== canonical) throw new Error("Pi could not verify the directory path.");
      await authorizeWrite(canonical, "write");
      if (checked(child, "write") !== canonical) throw new Error("Pi could not verify the admitted directory path.");
      try {
        await NodeFSP.mkdir(child);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (!(await NodeFSP.lstat(child)).isDirectory()) throw error;
      }
    });
  }

  return { checked, openVerifiedHandle, withVerifiedHandle, withReadableFile, mkdir, writeFile };
}

function registerManagedFilesystemTools(
  pi: ExtensionAPI,
  allows: (name: string) => boolean,
  authorizeWrite: AuthorizeWrite,
  allowedSkills?: ReadonlyArray<{ readonly path?: unknown }>,
) {
  const cwd = process.cwd();
  const { O_RDONLY, O_DIRECTORY } = NodeFS.constants;
  const operations = managedFilesystemOperations(cwd, authorizeWrite, allowedSkills);
  const { checked, openVerifiedHandle, withVerifiedHandle, withReadableFile, mkdir, writeFile } = operations;
  if (allows("read")) registerNative(pi, createReadToolDefinition(cwd, {
    operations: {
      access: (path) => NodeFSP.access(checked(path, "read"), NodeFS.constants.R_OK),
      readFile: (path) => withReadableFile(path, "read", (file) => file.readFile()),
      detectImageMimeType: (path) => withReadableFile(path, "read", (_file, anchor) =>
        detectSupportedImageMimeTypeFromFile(anchor)),
      async *createReadStream(path, { signal }) {
        const { handle } = await openVerifiedHandle(checked(path, "read"), "read", O_RDONLY);
        try {
          const stats = await handle.stat();
          const end = stats.isFile() && stats.size > 0 ? stats.size - 1 : undefined;
          for await (const chunk of handle.createReadStream({ end, autoClose: false })) {
            signal?.throwIfAborted();
            yield chunk;
          }
        } finally {
          await handle.close();
        }
      },
    },
  }));
  // Each invocation captures its own approved arguments, even when Pi runs tools concurrently.
  const writer = (intent?: FileIntent) => createWriteToolDefinition(cwd, {
    operations: { mkdir, writeFile: (path, content) => writeFile(path, content, "write", intent) },
  });
  const editor = (intent?: FileIntent) => createEditToolDefinition(cwd, {
    operations: {
      access: (path) => NodeFSP.access(checked(path, "edit"), NodeFS.constants.R_OK | NodeFS.constants.W_OK),
      readFile: (path) => withReadableFile(path, "edit", (file) => file.readFile()),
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
  if (allows("ls")) registerNative(pi, createLsToolDefinition(cwd, {
    operations: {
      exists: (path) => NodeFS.existsSync(checked(path, "ls")),
      stat: (path) => NodeFSP.stat(checked(path, "ls")),
      readdir: (path) => withVerifiedHandle(
        checked(path, "ls"), "ls", O_RDONLY | (O_DIRECTORY ?? 0),
        (_directory, anchor) => NodeFSP.readdir(anchor),
      ),
    },
  }));

  registerManagedSearchTools(pi, allows, cwd, operations);
}

function registerManagedSearchTools(
  pi: ExtensionAPI,
  allows: (name: string) => boolean,
  cwd: string,
  { checked, withVerifiedHandle }: ReturnType<typeof managedFilesystemOperations>,
) {
  const { O_RDONLY, O_DIRECTORY } = NodeFS.constants;
  const searchTarget = (handle: NativeFileHandle, canonical: string) =>
    process.platform === "linux" ? "/proc/" + process.pid + "/fd/" + handle.fd : canonical;

  // Pi invokes rg/fd itself. Keep its formatting and options, and give the child a
  // descriptor-backed search root because an operations check alone cannot pin it.
  if (allows("grep")) {
    const tool = createGrepToolDefinition(cwd, {
      operations: { isDirectory: (path) => NodeFS.statSync(checked(path, "grep")).isDirectory() },
    });
    registerNative(pi, {
      ...tool,
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof tool.execute>) {
        const path = checked(resolveNativeInput(params.path || ".", ctx?.cwd || cwd), "grep");
        return withVerifiedHandle(path, "grep", O_RDONLY, async (handle, _anchor, canonical) => {
          const target = searchTarget(handle, canonical);
          const result = await tool.execute(id, { ...params, path: target }, signal, update, ctx);
          if (target === canonical || (await handle.stat()).isDirectory()) return result;
          const prefix = String(handle.fd);
          for (const block of result.content) {
            if (block.type !== "text") continue;
            block.text = block.text.split("\n").map((line) =>
              line.startsWith(prefix + ":") || line.startsWith(prefix + "-")
                ? NodePath.basename(canonical) + line.slice(prefix.length)
                : line).join("\n");
          }
          return result;
        });
      },
    });
  }
  if (allows("find")) {
    const tool = createFindToolDefinition(cwd);
    registerNative(pi, {
      ...tool,
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof tool.execute>) {
        const path = checked(resolveNativeInput(params.path || ".", ctx?.cwd || cwd), "find");
        return withVerifiedHandle(path, "find", O_RDONLY | (O_DIRECTORY ?? 0),
          (handle, _anchor, canonical) => {
            const target = searchTarget(handle, canonical);
            const pattern = params.pattern.startsWith(canonical + NodePath.sep)
              ? target + params.pattern.slice(canonical.length)
              : params.pattern;
            return tool.execute(id, { ...params, path: target, pattern }, signal, update, ctx);
          });
      },
    });
  }
}
`;
