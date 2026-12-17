// @effect-diagnostics nodeBuiltinImport:off -- identity checks and bounded reads use one pinned handle.
import { personalDocumentTitle } from "../../../access/disclosure/personalDocument.ts";
import { documentDirectory, validDocumentName } from "../../../platform/filesystem/documentPath.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type {
  CurrentFileRequest,
  CurrentFileResponse,
  EditorDisclosure,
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
): Promise<Verdict | { readonly path: string; readonly stat: NodeFS.BigIntStats }> {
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
      if (index + 1 === segments.length) return { path: child, stat };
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

const inspectCurrent = Effect.fn("WorkspaceFiles.inspectCurrent")(function* ({
  projectId,
  directory,
  relativePath,
}: CurrentFileRequest) {
  return yield* inspectPath({
    config: { projectId, directory, respectGitignore: true },
    relativePath,
  });
});

export const readCurrentFile = Effect.fn("WorkspaceFiles.current")(function* (
  input: CurrentFileRequest,
) {
  const result = yield* inspectCurrent(input);
  if (typeof result === "string") {
    return {
      state: result === "not_authorized" ? "not_authorized" : "unavailable",
    } satisfies CurrentFileResponse;
  }
  const { stat } = result;
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { state: "unavailable" } as const;
  }
  return {
    state: "available",
    modifiedAt: stat.mtime.toISOString(),
    byteSize: Number(stat.size),
  } satisfies CurrentFileResponse;
});

function jsonDiagnostic(contents: string) {
  try {
    JSON.parse(contents);
    return { source: "JSON.parse", status: "valid" };
  } catch (error) {
    // Some JSON parsers echo the input. Only location data may leave this boundary.
    const position =
      error instanceof SyntaxError
        ? / at position (\d+) \(line \d+ column \d+\)$/u.exec(error.message)?.[1]
        : undefined;
    return {
      source: "JSON.parse",
      status: "invalid",
      ...(position ? { offset: Number(position) } : {}),
    };
  }
}

/** The caller has separately authorized this Bot, project and single request. */
export const readEditorMaterial = Effect.fn("WorkspaceFiles.readEditorMaterial")(function* (
  input: EditorDisclosure,
  baseDir?: string,
) {
  let result;
  if ("documentId" in input) {
    const title = yield* personalDocumentTitle(input.documentId, input.ownerBotId);
    if (!baseDir || !title || !validDocumentName(title)) return null;
    const path = NodePath.join(baseDir, documentDirectory(input.ownerBotId), title);
    const stat = yield* Effect.promise(() => lstat(path).catch(() => null));
    if (!stat) return null;
    result = { path, stat };
  } else result = yield* inspectCurrent(input);
  if (typeof result === "string") return null;
  const { path, stat } = result;
  const { revision, selection } = input;
  const matches = (candidate: NodeFS.BigIntStats) =>
    candidate.isFile() &&
    candidate.nlink === 1n &&
    sameInode(stat, candidate) &&
    candidate.size === BigInt(revision.byteSize) &&
    candidate.mtimeNs.toString() === revision.mtimeNs;
  if (!matches(stat) || revision.byteSize > 1024 * 1024) return null;
  return yield* Effect.tryPromise({
    try: async () => {
      const file = await NodeFSP.open(path, readRuleFlags);
      try {
        if (!matches(await file.stat({ bigint: true })) || (await NodeFSP.realpath(path)) !== path)
          return null;
        const bytes = Buffer.alloc(revision.byteSize);
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
          if (!bytesRead) return null;
          read += bytesRead;
        }
        if (
          NodeCrypto.createHash("sha256").update(bytes).digest("hex") !== revision.digest ||
          !matches(await file.stat({ bigint: true })) ||
          !matches(await lstat(path)) ||
          (await NodeFSP.realpath(path)) !== path ||
          bytes.includes(0)
        )
          return null;
        const contents = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        // CodeMirror counts UTF-16 offsets and maps each line break to one position.
        const text = contents.replace(/\r\n?/gu, "\n");
        if (selection && selection.to > text.length) return null;
        return {
          ...(input.includeName ? { name: NodePath.basename(path) } : {}),
          ...(selection ? { selection: text.slice(selection.from, selection.to) } : {}),
          ...(input.diagnostics
            ? {
                diagnostics: /\.json$/iu.test(path)
                  ? jsonDiagnostic(contents)
                  : { status: "unavailable" },
              }
            : {}),
        };
      } finally {
        await file.close();
      }
    },
    catch: () => "unavailable" as const,
  }).pipe(Effect.orElseSucceed(() => null));
});

/** The managed root must be resolved against the caller's authorization transaction.
 * @effect-expect-leaking SqlClient
 */
export class CurrentFileSource extends Context.Service<
  CurrentFileSource,
  {
    readonly read: typeof readCurrentFile;
    readonly readDisclosure: typeof readEditorMaterial;
  }
>()("@exodus/server/workspace/files/observation/workspaceFilePreview/CurrentFileSource") {}
