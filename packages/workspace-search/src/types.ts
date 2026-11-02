/**
 * Pluggable filesystem surface for search tools.
 * Adapters (ExecutionEnv, node fs, remote) supply these ops.
 * Paths passed to ops are absolute (or already resolved by the caller).
 */
export type DirEntryKind = "file" | "directory" | "other";

export type DirEntry = {
  readonly name: string;
  readonly kind: DirEntryKind;
};

export type WorkspaceFsOps = {
  readonly exists: (absolutePath: string) => Promise<boolean> | boolean;
  readonly isDirectory: (absolutePath: string) => Promise<boolean> | boolean;
  readonly listDir: (absolutePath: string) => Promise<readonly DirEntry[]> | readonly DirEntry[];
  readonly readText: (absolutePath: string) => Promise<string> | string;
};

export type GrepMatch = {
  readonly path: string;
  readonly line: number;
  readonly text: string;
};

export type GrepOptions = {
  readonly pattern: string;
  readonly root: string;
  readonly glob?: string;
  readonly ignoreCase?: boolean;
  readonly literal?: boolean;
  readonly context?: number;
  readonly limit?: number;
  /** Relative path prefixes to skip (posix-style, e.g. node_modules). */
  readonly skipDirNames?: readonly string[];
};

export type GrepResult = {
  readonly matches: readonly GrepMatch[];
  readonly matchLimitReached: boolean;
  readonly filesScanned: number;
};

export type FindOptions = {
  readonly pattern: string;
  readonly root: string;
  readonly limit?: number;
  readonly skipDirNames?: readonly string[];
};

export type FindResult = {
  readonly paths: readonly string[];
  readonly resultLimitReached: boolean;
};

export type LsOptions = {
  readonly absolutePath: string;
  readonly limit?: number;
};

export type LsResult = {
  readonly entries: readonly string[];
  readonly entryLimitReached: boolean;
};
