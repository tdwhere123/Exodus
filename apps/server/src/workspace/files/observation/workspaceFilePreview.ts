// @effect-diagnostics nodeBuiltinImport:off -- only path metadata and bounded ignore rules are read.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  CurrentFileRequest,
  CurrentFileResponse,
  WorkspaceFileWatchPreviewRequest,
  WorkspaceFileWatchPreviewResponse,
} from "@exodus/contracts/observation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HostProcess from "@exodus/shared/HostProcess";

import {
  canonicalWorkspaceFileConfig,
  compileGlob,
  isDeniedWatchRoot,
  pathWithinRoot,
  workspaceFileFilterDecision,
  type CanonicalWorkspaceFileConfig,
  type IgnoreRule,
} from "./workspaceFileSource.ts";
import { resolveWorkspaceFileWatchRoot } from "./workspaceFileWatchRoot.ts";

type Verdict = WorkspaceFileWatchPreviewResponse["verdict"];
const ruleLimit = 64 * 1024;
const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;
const readRuleFlags = NodeFS.constants.O_RDONLY | noFollow | (NodeFS.constants.O_NONBLOCK ?? 0);
const noEntry = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
const sameInode = (a: NodeFS.BigIntStats, b: NodeFS.BigIntStats) =>
  a.ino === b.ino && a.dev === b.dev;
const lstat = (name: string) => NodeFSP.lstat(name, { bigint: true });

/** Only the two ignore-control names are ever opened, never the candidate path. */
async function readPreviewRules(
  directory: string,
  relative: string,
  pinDirectories: boolean,
): Promise<IgnoreRule | null> {
  const expected = await lstat(directory);
  if (!expected.isDirectory() || (await NodeFSP.realpath(directory)) !== directory)
    throw new Error("Directory changed");
  const pinned = pinDirectories
    ? await NodeFSP.open(
        directory,
        NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | noFollow,
      )
    : undefined;
  try {
    const parent = pinned === undefined ? directory : `/proc/self/fd/${pinned.fd}`;
    const stillInside = async () => (await NodeFSP.realpath(parent)) === directory;
    if (
      !(await stillInside()) ||
      (pinned !== undefined && !sameInode(expected, await pinned.stat({ bigint: true })))
    ) {
      throw new Error("Directory changed");
    }
    const chunks: string[] = [];
    for (const name of [".gitignore", ".ignore"]) {
      const target = NodePath.join(parent, name);
      const named = await lstat(target).catch((error: unknown) => {
        if (noEntry(error)) return undefined;
        throw error;
      });
      if (named === undefined) continue;
      // No links or special files, including an ignore name changed during the check.
      if (!named.isFile() || named.nlink !== 1n || named.size > BigInt(ruleLimit))
        throw new Error("Ignore rule file unavailable");
      const file = await NodeFSP.open(target, readRuleFlags);
      try {
        const opened = await file.stat({ bigint: true });
        if (
          !opened.isFile() ||
          opened.nlink !== 1n ||
          !sameInode(named, opened) ||
          opened.size > BigInt(ruleLimit) ||
          (await NodeFSP.realpath(target)) !== NodePath.join(directory, name) ||
          !(await stillInside())
        ) {
          throw new Error("Ignore rule file changed");
        }
        // The extra byte detects growth after fstat without reading beyond a fixed limit.
        const buffer = Buffer.alloc(Number(opened.size) + 1);
        let size = 0;
        while (size < buffer.length) {
          const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
          if (bytesRead === 0) break;
          size += bytesRead;
        }
        if (size !== Number(opened.size)) throw new Error("Ignore rule file changed");
        chunks.push(buffer.toString("utf8", 0, size));
      } finally {
        await file.close();
      }
    }
    return chunks.some((chunk) => chunk !== "")
      ? { directory: relative, file: compileGlob(chunks.filter(Boolean).join("\n")) }
      : null;
  } finally {
    await pinned?.close();
  }
}

async function decidePath(
  root: string,
  config: CanonicalWorkspaceFileConfig,
  segments: ReadonlyArray<string>,
  pinDirectories: boolean,
): Promise<Verdict | NodeFS.BigIntStats> {
  try {
    if (!(await lstat(root)).isDirectory()) return "directory_unavailable";
  } catch {
    return "directory_unavailable";
  }
  const rules: IgnoreRule[] = [];
  let directory = root;
  let relative = "";
  for (const [index, segment] of segments.entries()) {
    if (config.respectGitignore) {
      try {
        const rule = await readPreviewRules(directory, relative, pinDirectories);
        if (rule !== null) rules.unshift(rule);
      } catch {
        return "policy_unavailable";
      }
    }
    relative = relative === "" ? segment : `${relative}/${segment}`;
    const child = NodePath.join(directory, segment);
    if (isDeniedWatchRoot(child, NodeOS.homedir(), NodePath.sep)) return "not_authorized";
    try {
      const stat = await lstat(child);
      if (stat.isSymbolicLink() || (await NodeFSP.realpath(child)) !== child)
        return "not_authorized";
      if (index + 1 < segments.length && !stat.isDirectory()) return "path_unavailable";
      if (!stat.isDirectory() && !stat.isFile()) return "path_unavailable";
      const verdict = workspaceFileFilterDecision(config, rules, relative, stat.isDirectory());
      if (verdict !== "matches") return verdict;
      if (index + 1 === segments.length) return stat;
    } catch {
      return "path_unavailable";
    }
    directory = child;
  }
  return "path_unavailable";
}

/** Resolve one selected path without subscribing or enumerating the directory. */
const inspectPath = Effect.fn("WorkspaceFileWatch.inspectPath")(function* (
  input: WorkspaceFileWatchPreviewRequest,
) {
  const segments = input.relativePath.split("/");
  if (
    !pathWithinRoot(input.relativePath) ||
    segments.length > 64 ||
    segments.some(
      (segment) =>
        segment.length === 0 ||
        segment === "." ||
        segment.includes("\\") ||
        segment.includes(":") ||
        segment.includes("\0"),
    )
  ) {
    return "not_authorized" as const;
  }
  const config = canonicalWorkspaceFileConfig(input.config);
  const pinDirectories = (yield* HostProcess.Platform) === "linux";
  return yield* resolveWorkspaceFileWatchRoot(config, null, true).pipe(
    Effect.flatMap(({ root }) =>
      Effect.promise(() => decidePath(root, config, segments, pinDirectories)),
    ),
    Effect.catchTags({
      WorkspaceFileWatchRejected: (error) =>
        Effect.succeed(
          error.reason === "not_authorized" ? error.reason : ("directory_unavailable" as const),
        ),
    }),
  );
});

export const previewWorkspaceFileWatch = Effect.fn("WorkspaceFileWatch.preview")(function* (
  input: WorkspaceFileWatchPreviewRequest,
) {
  const result = yield* inspectPath(input);
  return {
    verdict: typeof result === "string" ? result : "matches",
  } satisfies WorkspaceFileWatchPreviewResponse;
});

export const readCurrentFile = Effect.fn("WorkspaceFiles.current")(function* ({
  projectId,
  directory,
  relativePath,
}: CurrentFileRequest) {
  const result = yield* inspectPath({
    config: { projectId, directory, respectGitignore: true },
    relativePath,
  });
  if (typeof result === "string") {
    return {
      state: result === "not_authorized" ? "not_authorized" : "unavailable",
    } satisfies CurrentFileResponse;
  }
  if (!result.isFile() || result.nlink !== 1n || result.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { state: "unavailable" } as const;
  }
  return {
    state: "available",
    modifiedAt: result.mtime.toISOString(),
    byteSize: Number(result.size),
  } satisfies CurrentFileResponse;
});

export class CurrentFileSource extends Context.Service<
  CurrentFileSource,
  {
    readonly read: typeof readCurrentFile;
  }
>()("@exodus/server/workspace/files/observation/workspaceFilePreview/CurrentFileSource") {}
