// @effect-diagnostics nodeBuiltinImport:off -- bounded snapshots use native no-follow stat and digest reads.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  WORKSPACE_FILE_DIGEST_MAX_BYTES,
  compileGlob,
  passesWorkspaceFileFilter,
  type CanonicalWorkspaceFileConfig,
  type IgnoreRule,
  type WorkspaceFileEntryKind,
} from "./workspaceFileSource.ts";

const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;

export interface LiveEntry {
  readonly relativePath: string;
  readonly byteSize: number;
  readonly mtimeNs: string;
  readonly ino: string;
  readonly digest?: string;
  readonly entryKind: WorkspaceFileEntryKind;
}

const digestFile = async (absolute: string, byteSize: number) => {
  if (byteSize > WORKSPACE_FILE_DIGEST_MAX_BYTES || byteSize < 0) return undefined;
  const handle = await NodeFSP.open(absolute, NodeFS.constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) return undefined;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    while (position < byteSize) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
};

const absentDirectoryCode = (error: unknown) => {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
};

type ScanMode = "capacity" | "observation";

export const readWorkspaceFileEntry = async (
  root: string,
  relativePath: string,
  mode: ScanMode = "observation",
): Promise<LiveEntry | "missing" | "unreadable"> => {
  const absolute = NodePath.join(root, ...relativePath.split("/"));
  let stat: NodeFS.BigIntStats;
  try {
    stat = await NodeFSP.lstat(absolute, { bigint: true });
  } catch (error) {
    return absentDirectoryCode(error) ? "missing" : "unreadable";
  }
  const entryKind: WorkspaceFileEntryKind | undefined = stat.isSymbolicLink()
    ? "symlink"
    : stat.isDirectory()
      ? "directory"
      : stat.isFile()
        ? "file"
        : undefined;
  if (entryKind === undefined) return "missing";
  const byteSize = Number(stat.size);
  const digest =
    mode === "observation" && entryKind === "file"
      ? await digestFile(absolute, byteSize).catch(() => undefined)
      : undefined;
  return {
    relativePath,
    byteSize,
    mtimeNs: stat.mtimeNs.toString(),
    ino: stat.ino.toString(),
    ...(digest === undefined ? {} : { digest }),
    entryKind,
  };
};

export const readIgnorePolicy = async (
  root: string,
  directoryBudget: number,
  config?: CanonicalWorkspaceFileConfig,
): Promise<{ readonly rules: readonly IgnoreRule[]; readonly complete: boolean }> => {
  if (config && !config.respectGitignore) return { rules: [], complete: true };
  let complete = true;
  const rules: IgnoreRule[] = [];
  let directories = 0;
  const visit = async (directory: string, ancestors: ReadonlyArray<IgnoreRule>) => {
    directories += 1;
    if (directories > directoryBudget) {
      complete = false;
      return;
    }
    const absolute = NodePath.join(root, ...directory.split("/").filter((part) => part !== ""));
    let names: string[];
    try {
      names = await NodeFSP.readdir(absolute);
    } catch (error) {
      if (!absentDirectoryCode(error)) complete = false;
      return;
    }
    const chunks: string[] = [];
    for (const name of [".gitignore", ".ignore"]) {
      if (!names.includes(name)) continue;
      chunks.push(
        await NodeFSP.readFile(NodePath.join(absolute, name), "utf8").catch((error) => {
          if (!absentDirectoryCode(error)) complete = false;
          return "";
        }),
      );
    }
    let applicable = ancestors;
    if (chunks.some((chunk) => chunk !== "")) {
      const rule = {
        directory,
        file: compileGlob(chunks.filter((chunk) => chunk !== "").join("\n")),
      };
      rules.push(rule);
      applicable = [rule, ...ancestors];
    }
    for (const name of names) {
      if (name === ".git") continue;
      const relative = directory === "" ? name : `${directory}/${name}`;
      const stat = await NodeFSP.lstat(NodePath.join(absolute, name)).catch((error) => {
        if (!absentDirectoryCode(error)) complete = false;
        return undefined;
      });
      if (
        stat?.isDirectory() &&
        !stat.isSymbolicLink() &&
        (!config || passesWorkspaceFileFilter(config, applicable, relative, true))
      )
        await visit(relative, applicable);
    }
  };
  await visit("", []);
  return {
    rules: rules.toSorted((left, right) => right.directory.length - left.directory.length),
    complete,
  };
};

interface ScanResult {
  readonly entries: ReadonlyMap<string, LiveEntry>;
  readonly truncated: "directories" | "files" | null;
  /** Directories or files whose read failed. Absence is not recorded here. */
  readonly unreadable: readonly string[];
}

export const pathIsUnread = (relativePath: string, prefixes: readonly string[]) =>
  prefixes.some(
    (prefix) => prefix === "" || relativePath === prefix || relativePath.startsWith(`${prefix}/`),
  );

export const scanWorkspaceFileRoot = async (
  root: string,
  config: CanonicalWorkspaceFileConfig,
  rules: ReadonlyArray<IgnoreRule>,
  directoryBudget: number,
  fileBudget: number,
  mode: ScanMode = "observation",
): Promise<ScanResult> => {
  const entries = new Map<string, LiveEntry>();
  const unreadable: string[] = [];
  let directories = 0;
  let truncated: ScanResult["truncated"] = null;
  const visit = async (directory: string) => {
    if (truncated !== null) return;
    directories += 1;
    if (directories > directoryBudget) {
      truncated = "directories";
      return;
    }
    const absolute = NodePath.join(root, ...directory.split("/").filter((part) => part !== ""));
    let names: NodeFS.Dirent[];
    try {
      names = await NodeFSP.readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (!absentDirectoryCode(error)) unreadable.push(directory);
      return;
    }
    for (const name of names.toSorted((left, right) => left.name.localeCompare(right.name))) {
      if (truncated !== null) return;
      const relativePath = directory === "" ? name.name : `${directory}/${name.name}`;
      const isDirectory = name.isDirectory() && !name.isSymbolicLink();
      if (!passesWorkspaceFileFilter(config, rules, relativePath, isDirectory)) continue;
      if (isDirectory) {
        await visit(relativePath);
        continue;
      }
      if (entries.size >= fileBudget) {
        truncated = "files";
        return;
      }
      const entry = await readWorkspaceFileEntry(root, relativePath, mode);
      if (entry === "unreadable") {
        unreadable.push(relativePath);
        continue;
      }
      if (entry !== "missing") entries.set(relativePath, entry);
    }
  };
  await visit("");
  return { entries, truncated, unreadable };
};
