// Installed with the Pi extension, which cannot import Exodus packages.
export const MANAGED_WRITE_EXTENSION_SOURCE = String.raw`
type VerifiedParentDirectory = {
  readonly canonical: string;
  readonly stat: NodeFS.BigIntStats;
  readonly childPath: (name: string) => string;
  readonly verify: () => Promise<void>;
  readonly verifyIdentityOnly: () => Promise<boolean>;
};

type CreatedDirectory = {
  readonly canonical: string;
  readonly parentCanonical: string;
  readonly parentStat: NodeFS.BigIntStats;
  readonly stat: NodeFS.BigIntStats;
};

type PinnedEditTarget = {
  readonly sourcePath: string;
  readonly canonical: string;
  readonly stat: NodeFS.BigIntStats;
  readonly parentCanonical: string;
  readonly parentStat: NodeFS.BigIntStats;
};

function eisdirWriteError(op: string): NodeJS.ErrnoException {
  return Object.assign(new Error("EISDIR: illegal operation on a directory, " + op), {
    code: "EISDIR",
  });
}

async function lstatOptional(path: string): Promise<NodeFS.BigIntStats | undefined> {
  try {
    return await NodeFSP.lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function registerManagedWriteTools(
  pi: ExtensionAPI,
  allows: (name: string) => boolean,
  cwd: string,
  authorizeWrite: AuthorizeWrite,
  {
    checked,
    assertScopeMatchesRoot,
    openVerifiedHandle,
    withVerifiedHandle,
  }: ReturnType<typeof managedFilesystemOperations>,
) {
  const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } =
    NodeFS.constants;
  const linux = process.platform === "linux";

  function isVerifiedDirectoryStat(
    stat: NodeFS.BigIntStats,
    expected?: NodeFS.BigIntStats,
  ): boolean {
    if (stat.isSymbolicLink() || !stat.isDirectory() || (!linux && stat.ino === 0n)) return false;
    return expected === undefined || sameEntryIdentity(expected, stat, linux);
  }

  function allPathsMatchCanonical(
    canonical: string,
    tool: "write" | "edit",
    paths: ReadonlyArray<string | undefined>,
  ): boolean {
    for (const candidate of paths) {
      if (candidate !== undefined && !pathsEqual(checked(candidate, tool), canonical)) return false;
    }
    return true;
  }

  function assertWriteParentScope(dirCanonical: string, tool: "write" | "edit"): void {
    const scope = projectScope?.getStore();
    if (!scope) return;
    if (
      scope.operation.tool !== tool ||
      !isWithin(scope.root, dirCanonical) ||
      !isWithin(dirCanonical, scope.operation.path) ||
      pathsEqual(dirCanonical, scope.operation.path)
    ) {
      throw new Error("Invalid project approval.");
    }
  }

  async function withVerifiedParentDirectory<T>(
    parentPath: string,
    tool: "write" | "edit",
    expectedParentStat: NodeFS.BigIntStats | undefined,
    use: (parent: VerifiedParentDirectory) => Promise<T>,
  ): Promise<T> {
    const parentCanonical = checked(parentPath, tool);
    assertWriteParentScope(parentCanonical, tool);
    if (!pathsEqual(parentCanonical, parentPath)) {
      throw new Error("Pi could not verify the directory path.");
    }

    if (linux) {
      return withVerifiedHandle(
        parentCanonical,
        tool,
        O_RDONLY | (O_DIRECTORY ?? 0),
        async (parentHandle, parentAnchor, verifiedCanonical, parentOpened) => {
          if (!isVerifiedDirectoryStat(parentOpened, expectedParentStat)) {
            throw new Error("Pi could not verify the directory path.");
          }
          const verify = async () => {
            assertWriteParentScope(verifiedCanonical, tool);
            const named = await NodeFSP.lstat(verifiedCanonical, { bigint: true });
            const current = await parentHandle.stat({ bigint: true });
            if (
              !isVerifiedDirectoryStat(named, current) ||
              !isVerifiedDirectoryStat(current, parentOpened) ||
              (expectedParentStat !== undefined &&
                !sameEntryIdentity(expectedParentStat, current, true)) ||
              !allPathsMatchCanonical(verifiedCanonical, tool, [
                parentAnchor,
                verifiedCanonical,
                parentPath,
              ])
            ) {
              throw new Error("Pi could not verify the directory path.");
            }
          };
          const verifyIdentityOnly = async () => {
            try {
              const current = await parentHandle.stat({ bigint: true });
              return current.isDirectory() && sameEntryIdentity(parentOpened, current, true);
            } catch {
              return false;
            }
          };
          await verify();
          return use({
            canonical: verifiedCanonical,
            stat: parentOpened,
            childPath: (name) => NodePath.join(parentAnchor, name),
            verify,
            verifyIdentityOnly,
          });
        },
        parentCanonical,
        parentPath,
      );
    }

    // Windows cannot open directories via fs.open(O_DIRECTORY), and macOS lacks /proc/self/fd.
    // Verify canonical path, non-symlink status, and directory identity before and after effects.
    const parentStat = await NodeFSP.lstat(parentCanonical, { bigint: true });
    if (
      !isVerifiedDirectoryStat(parentStat, expectedParentStat) ||
      !allPathsMatchCanonical(parentCanonical, tool, [parentCanonical, parentPath])
    ) {
      throw new Error("Pi could not verify the directory path.");
    }
    const verify = async () => {
      assertWriteParentScope(parentCanonical, tool);
      const current = await NodeFSP.lstat(parentCanonical, { bigint: true });
      if (
        !isVerifiedDirectoryStat(current, parentStat) ||
        (expectedParentStat !== undefined &&
          !sameEntryIdentity(expectedParentStat, current, false)) ||
        !allPathsMatchCanonical(parentCanonical, tool, [parentCanonical, parentPath])
      ) {
        throw new Error("Pi could not verify the directory path.");
      }
    };
    const verifyIdentityOnly = async () => {
      try {
        if (!pathsEqual(checked(parentCanonical, tool), parentCanonical)) return false;
        const current = await NodeFSP.lstat(parentCanonical, { bigint: true });
        return isVerifiedDirectoryStat(current, parentStat);
      } catch {
        return false;
      }
    };
    return use({
      canonical: parentCanonical,
      stat: parentStat,
      childPath: (name) => NodePath.join(parentCanonical, name),
      verify,
      verifyIdentityOnly,
    });
  }

  async function cleanupCreatedFile(
    unlinkTarget: string,
    createdStat: NodeFS.BigIntStats,
    parent: VerifiedParentDirectory,
  ): Promise<void> {
    try {
      if (!(await parent.verifyIdentityOnly())) return;
      const current = await lstatOptional(unlinkTarget);
      if (
        !current ||
        current.isSymbolicLink() ||
        !current.isFile() ||
        (!linux && current.ino === 0n) ||
        current.size !== 0n ||
        !sameEntryIdentity(createdStat, current, linux)
      ) {
        return;
      }
      await NodeFSP.unlink(unlinkTarget);
    } catch {
      // Best-effort cleanup of our own newly created empty file; never mask original errors.
    }
  }

  async function cleanupCreatedDirectories(createdDirs: CreatedDirectory[]): Promise<void> {
    const dirs = createdDirs.splice(0).reverse();
    for (const dir of dirs) {
      try {
        if (!pathsEqual(checked(dir.parentCanonical, "write"), dir.parentCanonical)) continue;
        const parentNow = await lstatOptional(dir.parentCanonical);
        if (!parentNow || !isVerifiedDirectoryStat(parentNow, dir.parentStat)) continue;
        const dirNow = await lstatOptional(dir.canonical);
        if (!dirNow || !isVerifiedDirectoryStat(dirNow, dir.stat)) continue;
        await NodeFSP.rmdir(dir.canonical);
      } catch {
        // Non-empty or concurrently modified directories are preserved; never delete user content.
      }
    }
  }

  async function ensureDirectory(
    sourcePath: string,
    createdDirs: CreatedDirectory[],
    verifyPermission: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    const canonical = checked(sourcePath, "write");
    assertWriteParentScope(canonical, "write");
    const existing = await lstatOptional(canonical);
    signal?.throwIfAborted();
    if (existing !== undefined) {
      if (
        !isVerifiedDirectoryStat(existing) ||
        !allPathsMatchCanonical(canonical, "write", [canonical, sourcePath])
      ) {
        throw new Error("Pi could not verify the directory path.");
      }
      return;
    }
    const parentDir = NodePath.dirname(canonical);
    const dirName = NodePath.basename(canonical);
    if (parentDir === canonical || !dirName || dirName === "." || dirName === "..") {
      throw new Error("Pi could not verify the directory path.");
    }
    await ensureDirectory(parentDir, createdDirs, verifyPermission, signal);
    if (!pathsEqual(checked(sourcePath, "write"), canonical)) {
      throw new Error("Pi could not verify the directory path.");
    }
    await withVerifiedParentDirectory(parentDir, "write", undefined, async (parent) => {
      const child = parent.childPath(dirName);
      if (!allPathsMatchCanonical(canonical, "write", [child, sourcePath])) {
        throw new Error("Pi could not verify the directory path.");
      }
      await verifyPermission();
      assertWriteParentScope(canonical, "write");
      await parent.verify();
      signal?.throwIfAborted();
      projectScope?.getStore()?.verifyFile?.(createdDirs);
      if (!allPathsMatchCanonical(canonical, "write", [child, sourcePath])) {
        throw new Error("Pi could not verify the admitted directory path.");
      }
      await NodeFSP.mkdir(child);
      const createdStat = await NodeFSP.lstat(child, { bigint: true });
      if (!isVerifiedDirectoryStat(createdStat)) {
        throw new Error("Pi could not verify the directory path.");
      }
      createdDirs.push({
        canonical,
        parentCanonical: parent.canonical,
        parentStat: parent.stat,
        stat: createdStat,
      });
      await parent.verify();
      if (!allPathsMatchCanonical(canonical, "write", [child, sourcePath])) {
        throw new Error("Pi could not verify the directory path.");
      }
    });
  }

  async function verifyWriteHandleState(
    handle: NativeFileHandle,
    target: string,
    fileAnchor: string,
    canonical: string,
    sourcePath: string,
    tool: "write" | "edit",
    expectedStats: ReadonlyArray<NodeFS.BigIntStats | undefined>,
    pinnedSourcePath: string | undefined,
    errorMessage: string,
  ): Promise<NodeFS.BigIntStats> {
    const current = await handle.stat({ bigint: true });
    if (current.isDirectory()) throw eisdirWriteError(tool);
    if (!current.isFile()) throw new Error("Pi can only write regular files.");
    const named = await NodeFSP.lstat(target, { bigint: true });
    if (
      current.nlink !== 1n ||
      named.nlink !== 1n ||
      named.isSymbolicLink() ||
      (!linux && current.ino === 0n) ||
      !sameEntryIdentity(named, current, linux) ||
      expectedStats.some((stat) => stat !== undefined && !sameEntryIdentity(stat, current, linux)) ||
      !allPathsMatchCanonical(canonical, tool, [fileAnchor, target, sourcePath, pinnedSourcePath])
    ) {
      throw new Error(errorMessage);
    }
    return current;
  }

  async function writeFile(
    sourcePath: string,
    content: string,
    tool: "write" | "edit",
    intent?: FileIntent,
    pinnedEdit?: PinnedEditTarget,
    createdDirs: CreatedDirectory[] = [],
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const canonical = checked(sourcePath, tool);
    assertScopeMatchesRoot(canonical, tool);
    const parentDir = NodePath.dirname(canonical);
    const fileName = NodePath.basename(canonical);
    if (parentDir === canonical || !fileName || fileName === "." || fileName === "..") {
      throw eisdirWriteError(tool);
    }
    if (
      tool === "edit" &&
      (!pinnedEdit ||
        !pathsEqual(pinnedEdit.canonical, canonical) ||
        !pathsEqual(pinnedEdit.parentCanonical, parentDir) ||
        !pathsEqual(checked(pinnedEdit.sourcePath, "edit"), canonical))
    ) {
      throw new Error("Pi could not verify the write path.");
    }

    const verifyFile = projectScope?.getStore()?.verifyFile;
    verifyFile?.(createdDirs);
    await authorizeWrite(canonical, tool, intent && { ...intent, phase: "open" }, signal);
    signal?.throwIfAborted();
    verifyFile?.(createdDirs);
    const verifyPermission = async () => {
      signal?.throwIfAborted();
      await authorizeWrite(canonical, tool, intent && { ...intent, phase: "verify" }, signal);
      signal?.throwIfAborted();
    };
    if (tool === "write") await ensureDirectory(parentDir, createdDirs, verifyPermission, signal);
    await withVerifiedParentDirectory(parentDir, tool, pinnedEdit?.parentStat, async (parent) => {
      const target = parent.childPath(fileName);
      if (!allPathsMatchCanonical(canonical, tool, [target, sourcePath, pinnedEdit?.sourcePath])) {
        throw new Error("Pi could not verify the write path.");
      }

      const preStat = await lstatOptional(target);
      verifyFile?.(createdDirs);
      let openFlags = O_WRONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0);
      if (preStat !== undefined) {
        if (preStat.isSymbolicLink() || (!linux && preStat.ino === 0n)) {
          throw new Error("Pi could not verify the write path.");
        }
        if (preStat.isDirectory()) throw eisdirWriteError(tool);
        if (!preStat.isFile()) throw new Error("Pi can only write regular files.");
        if (preStat.nlink !== 1n) throw new Error("Pi can only write single-link regular files.");
        if (pinnedEdit !== undefined && !sameEntryIdentity(pinnedEdit.stat, preStat, linux)) {
          throw new Error("Pi could not verify the write path.");
        }
      } else {
        if (tool === "edit") throw new Error("Pi could not verify the write path.");
        // An exclusive create is itself the first effect. A late denial must
        // not expose an empty file, even momentarily.
        await verifyPermission();
        openFlags |= O_CREAT | O_EXCL;
      }

      await parent.verify();
      signal?.throwIfAborted();
      verifyFile?.(createdDirs);
      if (!allPathsMatchCanonical(canonical, tool, [target, sourcePath, pinnedEdit?.sourcePath])) {
        throw new Error("Pi could not verify the admitted write path.");
      }
      const handle = await NodeFSP.open(target, openFlags);
      let startedWrite = false;
      let opened: NodeFS.BigIntStats | undefined;
      try {
        const fileAnchor = linux ? "/proc/self/fd/" + handle.fd : canonical;
        opened = await handle.stat({ bigint: true });
        const verifyTarget = () => verifyWriteHandleState(
          handle,
          target,
          fileAnchor,
          canonical,
          sourcePath,
          tool,
          [opened, preStat, pinnedEdit?.stat],
          pinnedEdit?.sourcePath,
          "Pi could not verify the write path.",
        );
        if (preStat) {
          await verifyTarget();
          await verifyPermission();
        }
        assertScopeMatchesRoot(canonical, tool);
        await parent.verify();
        await verifyTarget();
        signal?.throwIfAborted();
        if (preStat) verifyFile?.(createdDirs);
        startedWrite = true;
        if (preStat) await handle.truncate(0);
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
        if (!preStat && !startedWrite && opened) await cleanupCreatedFile(target, opened, parent);
      }
    });
  }

  // Each invocation captures its own approved arguments, even when Pi runs tools concurrently.
  const writer = (intent?: FileIntent, signal?: AbortSignal) => {
    const createdDirs: CreatedDirectory[] = [];
    const tool = createWriteToolDefinition(cwd, {
      operations: {
        // Defer creation to writeFile so every directory uses the final file's
        // single approval and its already consumed location receipt.
        mkdir: async (path) => {
          signal?.throwIfAborted();
          assertWriteParentScope(checked(path, "write"), "write");
        },
        writeFile: (path, content) =>
          writeFile(path, content, "write", intent, undefined, createdDirs, signal),
      },
    });
    return {
      tool,
      cleanup: () => cleanupCreatedDirectories(createdDirs),
    };
  };

  const editor = (intent?: FileIntent, signal?: AbortSignal) => {
    let pinnedEdit: PinnedEditTarget | undefined;
    const tool = createEditToolDefinition(cwd, {
      operations: {
        async access(path) {
          signal?.throwIfAborted();
          const canonical = checked(path, "edit");
          assertScopeMatchesRoot(canonical, "edit");
          const stat = await NodeFSP.lstat(canonical, { bigint: true });
          if (stat.isSymbolicLink() || (!linux && stat.ino === 0n)) {
            throw new Error("Pi could not verify the opened filesystem path.");
          }
          if (stat.isDirectory()) throw eisdirWriteError("edit");
          if (!stat.isFile()) throw new Error("Pi can only edit regular files.");
          if (stat.nlink !== 1n) throw new Error("Pi can only edit single-link regular files.");
          if (!allPathsMatchCanonical(canonical, "edit", [canonical, path])) {
            throw new Error("Pi could not verify the opened filesystem path.");
          }
          await NodeFSP.access(canonical, NodeFS.constants.R_OK | NodeFS.constants.W_OK);
        },
        async readFile(path) {
          signal?.throwIfAborted();
          const verifyFile = projectScope?.getStore()?.verifyFile;
          verifyFile?.();
          const canonical = checked(path, "edit");
          assertScopeMatchesRoot(canonical, "edit");
          const parentDir = NodePath.dirname(canonical);
          const fileName = NodePath.basename(canonical);
          if (parentDir === canonical || !fileName || fileName === "." || fileName === "..") {
            throw eisdirWriteError("edit");
          }
          return withVerifiedParentDirectory(parentDir, "edit", undefined, async (parent) => {
            const target = parent.childPath(fileName);
            if (!allPathsMatchCanonical(canonical, "edit", [target, path])) {
              throw new Error("Pi could not verify the opened filesystem path.");
            }
            const opened = await openVerifiedHandle(target, "edit", O_RDONLY, canonical, path, true);
            try {
              await parent.verify();
              signal?.throwIfAborted();
              verifyFile?.();
              if (opened.opened.nlink !== 1n) throw new Error("Pi can only edit single-link regular files.");
              const data = await readVerifiedHandleAll(opened.handle);
              const currentAfter = await verifyWriteHandleState(
                opened.handle,
                target,
                opened.anchor,
                canonical,
                path,
                "edit",
                [opened.opened],
                undefined,
                "Pi could not verify the opened filesystem path.",
              );
              await parent.verify();
              verifyFile?.();
              pinnedEdit = {
                sourcePath: path,
                canonical,
                stat: currentAfter,
                parentCanonical: parent.canonical,
                parentStat: parent.stat,
              };
              return data;
            } finally {
              await opened.handle.close();
            }
          });
        },
        writeFile: (path, content) =>
          writeFile(path, content, "edit", intent, pinnedEdit, undefined, signal),
      },
    });
    return { tool };
  };

  if (allows("write")) registerNative(pi, {
    ...writer().tool,
    async execute(...args: Parameters<ReturnType<typeof writer>["tool"]["execute"]>) {
      const instance = writer(fileIntent(args[0], "write", args[1]), args[2]);
      try {
        return await instance.tool.execute(...args);
      } catch (error) {
        await instance.cleanup();
        throw error;
      }
    },
  });

  if (allows("edit")) registerNative(pi, {
    ...editor().tool,
    async execute(...args: Parameters<ReturnType<typeof editor>["tool"]["execute"]>) {
      return editor(fileIntent(args[0], "edit", args[1]), args[2]).tool.execute(...args);
    },
  });
}
`;
