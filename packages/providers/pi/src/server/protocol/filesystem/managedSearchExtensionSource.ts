// Installed with the Pi extension, which cannot import Exodus packages.
export const MANAGED_SEARCH_EXTENSION_SOURCE = String.raw`
type SearchToolResult = {
  content: Array<{ type: string; text?: string }>;
  details?: {
    matchLimitReached?: number;
    resultLimitReached?: number;
    truncation?: { truncated?: boolean };
    linesTruncated?: boolean;
  };
};

type VerifiedSearchTarget = {
  readonly target: string;
  readonly canonical: string;
  readonly isDirectory: boolean;
  readonly fdPrefix?: string;
  readonly verify: () => Promise<void>;
};

function throwIfSearchAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("Operation aborted");
}

function splitSearchTrailingNotice(
  text: string,
  hasNotice: boolean,
): { body: string; notice: string } {
  if (!hasNotice) return { body: text, notice: "" };
  const idx = text.lastIndexOf("\n\n[");
  if (idx === -1 || !text.endsWith("]")) return { body: text, notice: "" };
  return { body: text.slice(0, idx), notice: text.slice(idx) };
}

function rewriteFindPattern(pattern: string, canonical: string, target: string): string {
  if (target === canonical || typeof pattern !== "string") return pattern;
  return pattern.startsWith(canonical + NodePath.sep)
    ? target + pattern.slice(canonical.length)
    : pattern;
}

function registerManagedSearchTools(
  pi: ExtensionAPI,
  allows: (name: string) => boolean,
  cwd: string,
  {
    checked,
    assertScopeMatchesRoot,
    withVerifiedHandle,
    verifyOpenHandle,
    captureEntrySnapshot,
    verifyEntrySnapshot,
  }: ReturnType<typeof managedFilesystemOperations>,
) {
  const { O_RDONLY, O_DIRECTORY } = NodeFS.constants;
  const linux = process.platform === "linux";

  function isAllowedSearchChild(
    relativePath: string,
    canonicalRoot: string,
    tool: "grep" | "find",
    roots: ReturnType<typeof protectedPathRoots>,
  ): boolean {
    const trimmed = relativePath.endsWith("/") ? relativePath.slice(0, -1) : relativePath;
    if (!trimmed || NodePath.isAbsolute(trimmed)) return false;
    if (trimmed.split(/[\\/]/).some((segment) => segment === "..")) return false;
    const candidate = NodePath.resolve(canonicalRoot, trimmed);
    if (!isWithin(canonicalRoot, candidate)) return false;
    try {
      const targetCanonical = assertNotProtectedHostPath(candidate, cwd, tool, roots);
      if (!isWithin(canonicalRoot, targetCanonical)) return false;
      const scope = projectScope?.getStore();
      if (
        scope &&
        (!isWithin(scope.root, targetCanonical) || !isWithin(scope.operation.path, targetCanonical))
      ) {
        return false;
      }
      const target = NodeFS.lstatSync(targetCanonical, { throwIfNoEntry: false });
      if (tool === "find") return !!target && (target.isFile() || target.isDirectory());
      return pathsEqual(candidate, targetCanonical) && !!target?.isFile();
    } catch {
      return false;
    }
  }

  function finalizeGrepResult(result: SearchToolResult, verified: VerifiedSearchTarget): void {
    const hasNotice = Boolean(
      result.details?.matchLimitReached ||
        result.details?.truncation?.truncated ||
        result.details?.linesTruncated,
    );
    if (!verified.isDirectory) {
      const prefix = verified.fdPrefix;
      if (!prefix) return;
      const replacement = NodePath.basename(verified.canonical);
      for (const block of result.content) {
        if (block.type !== "text" || typeof block.text !== "string") continue;
        if (block.text === "No matches found") continue;
        const { body, notice } = splitSearchTrailingNotice(block.text, hasNotice);
        if (!body) continue;
        block.text =
          body
            .split("\n")
            .map((line) =>
              line.startsWith(prefix + ":") || line.startsWith(prefix + "-")
                ? replacement + line.slice(prefix.length)
                : line,
            )
            .join("\n") + notice;
      }
      return;
    }
    const checkedPaths = new Set<string>();
    const roots = protectedPathRoots(cwd);
    for (const block of result.content) {
      if (block.type !== "text" || typeof block.text !== "string") continue;
      if (block.text === "No matches found") continue;
      const { body } = splitSearchTrailingNotice(block.text, hasNotice);
      if (!body) continue;
      for (const line of body.split("\n")) {
        // Pi formats matches as path:line: text and context as path-line- text.
        // A filename may itself contain either separator.
        let verifiedLine = false;
        for (const match of line.matchAll(/(?::\d+: |-\d+- )/g)) {
          const rel = line.slice(0, match.index);
          if (checkedPaths.has(rel) || isAllowedSearchChild(rel, verified.canonical, "grep", roots)) {
            checkedPaths.add(rel);
            verifiedLine = true;
            break;
          }
        }
        if (!verifiedLine) throw new Error("Pi could not verify the search path.");
      }
    }
  }

  function finalizeFindResult(result: SearchToolResult, verified: VerifiedSearchTarget): void {
    const roots = protectedPathRoots(cwd);
    const hasNotice = Boolean(
      result.details?.resultLimitReached || result.details?.truncation?.truncated,
    );
    for (const block of result.content) {
      if (block.type !== "text" || typeof block.text !== "string") continue;
      if (block.text === "No files found matching pattern") continue;
      const { body, notice } = splitSearchTrailingNotice(block.text, hasNotice);
      if (!body) continue;
      const lines = body.split("\n");
      const kept = lines.filter((line) => isAllowedSearchChild(line, verified.canonical, "find", roots));
      if (kept.length === 0) {
        block.text = "No files found matching pattern";
        result.details = undefined;
      } else if (kept.length !== lines.length) {
        block.text = kept.join("\n") + notice;
      }
    }
  }

  async function withVerifiedSearchTarget<T>(
    sourcePath: string,
    tool: "grep" | "find",
    requireDirectory: boolean,
    signal: AbortSignal | undefined,
    use: (verified: VerifiedSearchTarget) => Promise<T>,
  ): Promise<T> {
    throwIfSearchAborted(signal);
    const canonical = checked(sourcePath, tool);
    assertScopeMatchesRoot(canonical, tool);

    if (linux) {
      const flags = O_RDONLY | (requireDirectory ? (O_DIRECTORY ?? 0) : 0);
      return withVerifiedHandle(
        canonical,
        tool,
        flags,
        async (handle, anchor, verifiedCanonical, opened) => {
          if (requireDirectory) {
            if (!opened.isDirectory()) {
              throw Object.assign(new Error("ENOTDIR: not a directory: " + verifiedCanonical), {
                code: "ENOTDIR",
              });
            }
          } else if (!opened.isDirectory() && !opened.isFile()) {
            throw new Error("Pi can only search regular files or directories.");
          }
          const verify = async () => {
            throwIfSearchAborted(signal);
            await verifyOpenHandle(
              handle,
              anchor,
              verifiedCanonical,
              sourcePath,
              opened,
              tool,
              requireDirectory,
            );
          };
          await verify();
          const target = "/proc/" + process.pid + "/fd/" + handle.fd;
          return use({
            target,
            canonical: verifiedCanonical,
            isDirectory: opened.isDirectory(),
            fdPrefix: opened.isDirectory() ? undefined : String(handle.fd),
            verify,
          });
        },
        canonical,
        sourcePath,
      );
    }

    // Windows cannot fs.open directories and macOS lacks /proc/<pid>/fd/<fd>.
    // Verify non-symlink entry identity, canonical path, and scope before and after Pi runs rg/fd.
    const snapshot = await captureEntrySnapshot(sourcePath, tool, requireDirectory);
    const verify = async () => {
      throwIfSearchAborted(signal);
      await verifyEntrySnapshot(snapshot);
    };
    await verify();
    return use({
      target: snapshot.canonical,
      canonical: snapshot.canonical,
      isDirectory: snapshot.stat.isDirectory(),
      verify,
    });
  }

  // Pi invokes rg/fd directly. Preserve its tool definition, formatting, parameters, and abort
  // handling while pinning the Linux root via /proc/<pid>/fd and re-checking non-Linux snapshots.
  if (allows("grep")) {
    const baseGrep = createGrepToolDefinition(cwd);
    registerNative(pi, {
      ...baseGrep,
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof baseGrep.execute>) {
        const sourcePath = resolveNativeInput(params.path || ".", ctx?.cwd || cwd);
        return withVerifiedSearchTarget(sourcePath, "grep", false, signal, async (verified) => {
          const tool = createGrepToolDefinition(cwd, {
            operations: {
              async isDirectory(candidate: string) {
                if (!pathsEqual(candidate, verified.target)) {
                  throw new Error("Pi could not verify the search path.");
                }
                await verified.verify();
                return verified.isDirectory;
              },
            },
          });
          const result = await tool.execute(
            id,
            { ...params, path: verified.target },
            signal,
            update,
            ctx,
          );
          await verified.verify();
          finalizeGrepResult(result as SearchToolResult, verified);
          await verified.verify();
          return result;
        });
      },
    });
  }

  if (allows("find")) {
    const baseFind = createFindToolDefinition(cwd);
    type FindOps = NonNullable<NonNullable<Parameters<typeof createFindToolDefinition>[1]>["operations"]>;
    registerNative(pi, {
      ...baseFind,
      async execute(...[id, params, signal, update, ctx]: Parameters<typeof baseFind.execute>) {
        const sourcePath = resolveNativeInput(params.path || ".", ctx?.cwd || cwd);
        return withVerifiedSearchTarget(sourcePath, "find", true, signal, async (verified) => {
          const pattern = rewriteFindPattern(params.pattern, verified.canonical, verified.target);
          // Provide exists() without glob() so Pi 1.12 still runs fd while preventing
          // findExisting() from probing unchecked Unicode/case spelling variants.
          const tool = createFindToolDefinition(cwd, {
            operations: {
              async exists(candidate: string) {
                if (!pathsEqual(candidate, verified.target)) {
                  throw new Error("Pi could not verify the directory path.");
                }
                await verified.verify();
                return true;
              },
            } satisfies Pick<FindOps, "exists"> as FindOps,
          });
          const result = await tool.execute(
            id,
            { ...params, path: verified.target, pattern },
            signal,
            update,
            ctx,
          );
          await verified.verify();
          finalizeFindResult(result as SearchToolResult, verified);
          await verified.verify();
          return result;
        });
      },
    });
  }
}
`;
