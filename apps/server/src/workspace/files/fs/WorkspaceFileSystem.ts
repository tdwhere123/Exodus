// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { ServerConfig } from "../../../platform/config/ServerConfig.ts";
import { documentDirectory, validDocumentName } from "../../../platform/filesystem/documentPath.ts";

import * as Clock from "effect/Clock";
import type {
  FilesystemGetMetadataInput,
  FilesystemGetMetadataResult,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
} from "@exodus/contracts/workspace";
import {
  commitWorkspaceWrite,
  REVIEWED_EXISTING_MAX_BYTES,
  type ReviewedExistingFileAuthority,
  type VerifiedWriteResult,
  withFileLock,
  WorkspaceFileConflictError,
} from "./fileContentRevision.ts";
import { noteSelfWrite, type SelfWriteOrigin } from "../leases/selfWriteLog.ts";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { makeIsServerInternalPath } from "../../../access/policy/PolicyEngine.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import {
  WorkspaceFileAlreadyExistsError,
  WorkspaceFilePathEscapeError,
  type WorkspaceFileSystemError,
  WorkspaceFileSystemOperationError,
  WorkspaceFileTooLargeError,
  WorkspacePathNotFileError,
} from "./io/WorkspaceFileErrors.ts";
import { makeWorkspaceFileReader } from "./io/WorkspaceFileReader.ts";

// NTFS reaches .git through trailing dots/spaces, stream suffixes and GIT~1; compare uppercased names.
const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

export {
  WorkspaceBinaryFileError,
  WorkspaceFileAlreadyExistsError,
  WorkspaceFilePathEscapeError,
  WorkspaceFileSystemError,
  WorkspaceFileSystemOperationError,
  WorkspaceFileTooLargeError,
  WorkspacePathNotFileError,
} from "./io/WorkspaceFileErrors.ts";

interface ReviewedEntryIdentity {
  readonly device: string;
  readonly inode: string;
  readonly birthtime: number | null;
}

/** Server-only additional restrictions. Not a write permit, RPC payload or execution callback. */
export interface ReviewedExistingWorkspaceWrite {
  readonly rootIdentity: ReviewedEntryIdentity & { readonly realPath: string };
  readonly targetIdentity: ReviewedEntryIdentity;
  readonly baseDigest: string;
  readonly resultDigest: string;
  readonly authority: ReviewedExistingFileAuthority;
}

interface ReviewedTarget {
  readonly proof: ReviewedExistingWorkspaceWrite;
  readonly signal: AbortSignal;
}

const matchesReviewedIdentity = (stat: NodeFS.BigIntStats, expected: ReviewedEntryIdentity) =>
  stat.ino > 0n &&
  stat.dev >= 0n &&
  String(stat.ino) === expected.inode &&
  String(stat.dev) === expected.device &&
  expected.birthtime !== null &&
  stat.birthtime.getTime() === expected.birthtime;

const reviewedText = (value: string) =>
  value.length <= 65_536 &&
  Buffer.byteLength(value, "utf8") <= REVIEWED_EXISTING_MAX_BYTES &&
  !value.includes("\0") &&
  new TextDecoder().decode(new TextEncoder().encode(value)) === value;

export class WorkspaceFileSystem extends Context.Service<
  WorkspaceFileSystem,
  {
    readonly getMetadata: (
      input: FilesystemGetMetadataInput,
    ) => Effect.Effect<FilesystemGetMetadataResult>;

    readonly readFile: (
      input: ProjectReadFileInput,
    ) => Effect.Effect<
      ProjectReadFileResult,
      WorkspaceFileSystemError | WorkspacePaths.WorkspacePathOutsideRootError
    >;
    /** Known-workspace canonical path check. It does not read file bytes. */
    readonly containWriteTarget: (input: {
      readonly cwd: string;
      readonly relativePath: string;
    }) => Effect.Effect<
      {
        readonly relativePath: string;
        readonly realTargetPath: string;
        readonly realWorkspaceRoot: string;
      },
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    /**
     * Bounded binary read and write through a handle opened under the verified
     * parent directory. Callers do not receive a path they can open themselves.
     */
    readonly openBoundedBytes: (input: {
      readonly cwd: string;
      readonly relativePath: string;
    }) => Effect.Effect<
      {
        readonly read: (
          maxBytes: number,
        ) => Effect.Effect<
          Uint8Array,
          | WorkspaceFileSystemError
          | WorkspaceFileTooLargeError
          | WorkspacePaths.WorkspacePathOutsideRootError
          | KnownWorkspaces.UnknownWorkspaceError
        >;
        readonly write: (
          body: Uint8Array,
        ) => Effect.Effect<
          void,
          | WorkspaceFileSystemError
          | WorkspacePaths.WorkspacePathOutsideRootError
          | KnownWorkspaces.UnknownWorkspaceError
        >;
        readonly create: (
          body: Uint8Array,
        ) => Effect.Effect<
          void,
          | WorkspaceFileSystemError
          | WorkspaceFileAlreadyExistsError
          | WorkspacePaths.WorkspacePathOutsideRootError
          | KnownWorkspaces.UnknownWorkspaceError
        >;
      },
      | WorkspaceFileSystemError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
    /** The second argument grants one user document; the third only narrows an existing write. */
    readonly writeFile: (
      input: ProjectWriteFileInput & { readonly origin?: SelfWriteOrigin },
      documentOwner?: BotId,
      reviewedExisting?: ReviewedExistingWorkspaceWrite,
    ) => Effect.Effect<
      ProjectWriteFileResult,
      | WorkspaceFileSystemError
      | WorkspaceFileConflictError
      | WorkspacePaths.WorkspacePathOutsideRootError
      | KnownWorkspaces.UnknownWorkspaceError
    >;
  }
>()("@exodus/server/workspace/files/fs/WorkspaceFileSystem") {}

const isBoundedOperationError = Schema.is(
  Schema.Union([
    WorkspaceFileSystemOperationError,
    WorkspaceFilePathEscapeError,
    WorkspacePathNotFileError,
    WorkspacePaths.WorkspacePathOutsideRootError,
  ]),
);

const UTF8_BOM = "\uFEFF";

async function startsWithUtf8Bom(handle: NodeFSP.FileHandle): Promise<boolean> {
  const { bytesRead, buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
  return bytesRead === 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
}

const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;
const lstatIfPresent = (target: string) =>
  NodeFSP.lstat(target, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });

const sameInode = (left: NodeFS.BigIntStats, right: NodeFS.BigIntStats) =>
  left.dev === right.dev && left.ino === right.ino;

const openNoFollow = (target: string, flags: number) =>
  NodeFSP.open(target, flags).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP") return undefined;
    throw error;
  });

async function verifyReviewedExisting(
  handle: NodeFSP.FileHandle,
  target: string,
  canonicalTarget: string,
  opened: NodeFS.BigIntStats,
  reviewed: ReviewedTarget,
): Promise<boolean> {
  const { proof } = reviewed;
  if (
    !matchesReviewedIdentity(opened, proof.targetIdentity) ||
    opened.size > BigInt(REVIEWED_EXISTING_MAX_BYTES)
  )
    return false;
  const body = Buffer.alloc(Number(opened.size));
  let offset = 0;
  while (offset < body.length) {
    const { bytesRead } = await handle.read(body, offset, body.length - offset, offset);
    if (bytesRead <= 0) return false;
    offset += bytesRead;
  }
  const base = new TextDecoder().decode(body);
  if (
    !reviewedText(base) ||
    !Buffer.from(base, "utf8").equals(body) ||
    NodeCrypto.createHash("sha256").update(body).digest("hex") !== proof.baseDigest
  )
    return false;
  const current = await handle.stat({ bigint: true });
  const named = await lstatIfPresent(target);
  const root = await lstatIfPresent(proof.rootIdentity.realPath);
  return (
    current.isFile() &&
    current.nlink === 1n &&
    matchesReviewedIdentity(current, proof.targetIdentity) &&
    current.size === opened.size &&
    current.mtimeNs === opened.mtimeNs &&
    named?.isFile() === true &&
    named.nlink === 1n &&
    sameInode(current, named) &&
    named.size === current.size &&
    named.mtimeNs === current.mtimeNs &&
    root?.isDirectory() === true &&
    matchesReviewedIdentity(root, proof.rootIdentity) &&
    (await NodeFSP.realpath(target)) === canonicalTarget
  );
}

async function writeVerifiedTarget(
  target: string,
  canonicalTarget: string,
  contents: string | Uint8Array,
  exclusive = false,
  reviewed?: ReviewedTarget,
): Promise<VerifiedWriteResult> {
  const flags = NodeFS.constants.O_RDWR | noFollow | (NodeFS.constants.O_NONBLOCK ?? 0);
  let created = reviewed === undefined;
  const handle =
    reviewed !== undefined
      ? await openNoFollow(target, flags)
      : await NodeFSP.open(
          target,
          flags | NodeFS.constants.O_CREAT | NodeFS.constants.O_EXCL,
        ).catch(async (error: NodeJS.ErrnoException) => {
          if (typeof contents !== "string" && error.code === "ELOOP") return undefined;
          if (error.code !== "EEXIST") throw error;
          if (exclusive) return "exists" as const;
          created = false;
          return typeof contents === "string"
            ? NodeFSP.open(target, flags)
            : openNoFollow(target, flags);
        });
  if (handle === "exists" || handle === undefined) return handle ?? null;
  try {
    const info = await handle.stat({ bigint: true });
    let valid = false;
    try {
      const named = await lstatIfPresent(target);
      valid =
        info.isFile() &&
        info.nlink === 1n &&
        named?.isFile() === true &&
        named.nlink === 1n &&
        sameInode(info, named) &&
        (await NodeFSP.realpath(target)) === canonicalTarget;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (
        code !== "ENOENT" &&
        code !== "ENOTDIR" &&
        (typeof contents === "string" || code !== "ELOOP")
      )
        throw error;
    } finally {
      if (!valid && created) {
        const named = await lstatIfPresent(target);
        if (named?.isFile() && named.nlink === 1n && named.size === 0n && sameInode(info, named)) {
          await NodeFSP.unlink(target);
        }
      }
    }
    if (!valid) return null;
    if (
      reviewed !== undefined &&
      (typeof contents !== "string" ||
        !(await verifyReviewedExisting(handle, target, canonicalTarget, info, reviewed)))
    )
      return null;
    // Only the text editor hides the existing BOM; binary writes are exact bytes.
    const keepsBom =
      reviewed === undefined &&
      typeof contents === "string" &&
      info.size >= 3n &&
      !contents.startsWith(UTF8_BOM) &&
      (await startsWithUtf8Bom(handle));
    const output = keepsBom ? UTF8_BOM + contents : contents;
    reviewed?.signal.throwIfAborted();
    await handle.truncate(0);
    await handle.writeFile(output);
    return { created, contents: output };
  } finally {
    await handle.close();
  }
}

async function readVerifiedBytes(
  target: string,
  canonicalTarget: string,
  maxBytes: number,
): Promise<Uint8Array | { readonly tooLarge: number } | null> {
  const flags = NodeFS.constants.O_RDONLY | noFollow | (NodeFS.constants.O_NONBLOCK ?? 0);
  const handle = await openNoFollow(target, flags);
  if (handle === undefined) return null;
  try {
    const info = await handle.stat({ bigint: true });
    const named = await lstatIfPresent(target);
    const valid =
      info.isFile() &&
      info.nlink === 1n &&
      named?.isFile() === true &&
      named.nlink === 1n &&
      sameInode(info, named) &&
      (await NodeFSP.realpath(target)) === canonicalTarget;
    if (!valid) return null;
    const byteSize = Number(info.size);
    if (byteSize > maxBytes) return { tooLarge: byteSize };
    const buffer = Buffer.alloc(byteSize);
    let offset = 0;
    while (offset < byteSize) {
      const { bytesRead } = await handle.read(buffer, offset, byteSize - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** @public */
export const make = Effect.gen(function* () {
  const path = yield* Path.Path;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  const { baseDir } = yield* ServerConfig;
  const { getMetadata, readFile } = yield* makeWorkspaceFileReader(isServerInternalPath);

  /** Both paths must already be real paths. */
  const isInsideRealRoot = (realWorkspaceRoot: string, realPath: string) => {
    const relative = path.relative(realWorkspaceRoot, realPath);
    return !(
      relative.startsWith(`..${path.sep}`) ||
      relative === ".." ||
      path.isAbsolute(relative)
    );
  };

  // Reject Git folders, including renamed bare repos whose config/hooks can execute; paths must be normalized.
  // Stop at linked worktrees' .git files since worktrees can sit inside bare repos.
  const isInGitFolder = async (absolutePath: string) => {
    if (absolutePath.split(path.sep).some(isGitMetadataName)) return true;
    for (let folder = path.dirname(absolutePath); ; folder = path.dirname(folder)) {
      const [head, commondir, objects, refs, dotGit] = await Promise.all(
        ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
          NodeFSP.lstat(path.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
            // Any other failure leaves the folder unknown, so the write is refused.
            if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
            throw error;
          }),
        ),
      );
      // Git recognizes HEAD with commondir or objects/refs as a repository.
      if (head && (commondir || (objects && refs))) return true;
      if (dotGit?.isFile() || path.dirname(folder) === folder) return false;
    }
  };

  // Resolve existing ancestors and reject dangling links so creation cannot follow symlinks outside root.
  const resolveWriteTarget = Effect.fn("WorkspaceFileSystem.resolveWriteTarget")(function* (
    input: Pick<ProjectWriteFileInput, "cwd" | "relativePath">,
  ) {
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      // Resolve `..` in cwd the way the relative path was resolved, before following links.
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });

    // Split the host path, not the display relativePath: on POSIX `\` is a file name character.
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            // Only a missing entry is skipped; one that exists but cannot resolve is a dangling link.
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    // The path as named is checked too: a `.git/config` symlink resolves away the `.git`.
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const inGitFolder = Effect.fn("WorkspaceFileSystem.inGitFolder")((checkedPath: string) =>
      Effect.tryPromise({
        try: () => isInGitFolder(checkedPath),
        catch: (cause) =>
          new WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: checkedPath,
            operation: "stat",
            cause,
          }),
      }),
    );
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* inGitFolder(realTargetPath)) ||
      (yield* inGitFolder(namedTargetPath)) ||
      (yield* isServerInternalPath(realTargetPath)) ||
      (yield* isServerInternalPath(namedTargetPath))
    ) {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    return { relativePath: target.relativePath, realTargetPath, realWorkspaceRoot };
  });

  async function descendVerified<A>(
    root: string,
    target: string,
    pinDirectories: boolean,
    onFile: (child: string, canonicalTarget: string) => Promise<A | null>,
    reviewed?: ReviewedTarget,
  ): Promise<A | null> {
    const parentSegments = path
      .relative(root, path.dirname(target))
      .split(path.sep)
      .filter(Boolean);
    const descend = async (
      directory: string,
      expected: string,
      depth: number,
    ): Promise<A | null> => {
      const named = await lstatIfPresent(directory);
      if (!named?.isDirectory()) return null;
      if (
        depth === 0 &&
        reviewed !== undefined &&
        !matchesReviewedIdentity(named, reviewed.proof.rootIdentity)
      )
        return null;
      const handle = pinDirectories
        ? await NodeFSP.open(
            directory,
            NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | noFollow,
          )
        : undefined;
      try {
        // Node lacks mkdirat/openat. Linux procfs resolves the held directory descriptor.
        const parent = handle === undefined ? directory : `/proc/self/fd/${handle.fd}`;
        if (handle !== undefined && !sameInode(named, await handle.stat({ bigint: true })))
          return null;
        const segment = parentSegments[depth];
        const childName = segment ?? path.basename(target);
        const child = path.join(parent, childName);
        const expectedChild = path.join(expected, childName);
        if (isGitMetadataName(childName) || (await NodeFSP.realpath(parent)) !== expected)
          return null;
        if (segment === undefined) {
          if ((await isInGitFolder(target)) || (await NodeFSP.realpath(parent)) !== expected) {
            return null;
          }
          return await onFile(child, target);
        }
        if ((await lstatIfPresent(child)) === undefined) {
          if (reviewed !== undefined) return null;
          if (
            (await isInGitFolder(expectedChild)) ||
            (await NodeFSP.realpath(parent)) !== expected
          ) {
            return null;
          }
          await NodeFSP.mkdir(child).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "EEXIST") throw error;
          });
        }
        return await descend(child, expectedChild, depth + 1);
      } finally {
        await handle?.close();
      }
    };
    return descend(root, root, 0);
  }

  async function writeFromVerifiedParent(
    root: string,
    target: string,
    contents: string | Uint8Array,
    pinDirectories: boolean,
    exclusive: boolean,
    reviewed?: ReviewedTarget,
  ) {
    return descendVerified(
      root,
      target,
      pinDirectories,
      (child, canonicalTarget) =>
        writeVerifiedTarget(child, canonicalTarget, contents, exclusive, reviewed),
      reviewed,
    );
  }

  const containWriteTarget: WorkspaceFileSystem["Service"]["containWriteTarget"] = Effect.fn(
    "WorkspaceFileSystem.containWriteTarget",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    return yield* resolveWriteTarget(input);
  });

  const writeFile: WorkspaceFileSystem["Service"]["writeFile"] = Effect.fn(
    "WorkspaceFileSystem.writeFile",
  )(function* (input, documentOwner?: BotId, reviewedExisting?: ReviewedExistingWorkspaceWrite) {
    const { relativePath, realTargetPath, realWorkspaceRoot } = yield* documentOwner === undefined
      ? containWriteTarget(input)
      : resolveWriteTarget(input);
    if (documentOwner !== undefined) {
      const name = path.basename(input.relativePath);
      if (
        input.cwd !== baseDir ||
        !validDocumentName(name) ||
        input.relativePath !== documentDirectory(documentOwner) + "/" + name ||
        realTargetPath !== path.join(realWorkspaceRoot, input.relativePath)
      ) {
        return yield* new WorkspaceFilePathEscapeError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedWorkspaceRoot: realWorkspaceRoot,
          resolvedPath: realTargetPath,
        });
      }
    }
    if (
      reviewedExisting !== undefined &&
      (documentOwner !== undefined ||
        input.origin !== "managed" ||
        input.forceOverwrite === true ||
        input.expectedAbsent === true ||
        input.expectedDigest !== reviewedExisting.baseDigest ||
        !/^[a-f0-9]{64}$/.test(reviewedExisting.baseDigest) ||
        !reviewedText(input.contents) ||
        NodeCrypto.createHash("sha256").update(input.contents).digest("hex") !==
          reviewedExisting.resultDigest ||
        input.cwd !== reviewedExisting.rootIdentity.realPath ||
        realWorkspaceRoot !== input.cwd ||
        relativePath !== input.relativePath ||
        realTargetPath !== path.resolve(realWorkspaceRoot, relativePath))
    )
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    const platform = yield* HostProcess.Platform;
    const committed = yield* Effect.tryPromise({
      try: (signal) =>
        commitWorkspaceWrite({
          signal,
          absolutePath: realTargetPath,
          relativePath,
          contents: input.contents,
          expectedDigest: input.expectedDigest,
          expectedMtimeNs: input.expectedMtimeNs,
          expectedAbsent: input.expectedAbsent,
          forceOverwrite: input.forceOverwrite,
          reviewedExistingAuthority: reviewedExisting?.authority,
          write: (contents) =>
            writeFromVerifiedParent(
              realWorkspaceRoot,
              realTargetPath,
              contents,
              platform === "linux",
              input.expectedAbsent === true,
              reviewedExisting === undefined ? undefined : { proof: reviewedExisting, signal },
            ),
        }),
      catch: (cause) =>
        new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause,
        }),
    });
    if (committed.kind === "rejected") {
      return yield* new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }
    if (committed.kind === "conflict") return yield* committed.conflict;
    // Editor autosave overwrites existing files, which leaves the indexed paths unchanged, and
    // fff's watcher applies the new contents on its own. A forced rescan re-walks the whole
    // workspace, and the save would wait for it.
    if (committed.created && documentOwner === undefined) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    noteSelfWrite({
      cwd: input.cwd,
      relativePath,
      digest: committed.revision.digest,
      mtimeNs: committed.revision.mtimeNs,
      byteSize: committed.revision.byteSize,
      origin: input.origin ?? "user",
      atMs: yield* Clock.currentTimeMillis,
    });
    return {
      relativePath,
      digest: committed.revision.digest,
      mtimeNs: committed.revision.mtimeNs,
      byteSize: committed.revision.byteSize,
    };
  });

  const asBoundedOperation = (
    cause: unknown,
    operation: "read" | "write-file",
    input: { readonly cwd: string; readonly relativePath: string },
    resolvedPath: string,
  ) =>
    isBoundedOperationError(cause)
      ? cause
      : new WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath,
          operationPath: resolvedPath,
          operation,
          cause,
        });

  const openBoundedBytes: WorkspaceFileSystem["Service"]["openBoundedBytes"] = Effect.fn(
    "WorkspaceFileSystem.openBoundedBytes",
  )(function* (input) {
    yield* knownWorkspaces.assertContains(input.cwd);
    const contained = yield* resolveWriteTarget(input);
    if (yield* isServerInternalPath(contained.realTargetPath)) {
      return yield* new WorkspacePaths.WorkspacePathOutsideRootError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
      });
    }
    const pinDirectories = (yield* HostProcess.Platform) === "linux";
    const escaped = () =>
      new WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: contained.realWorkspaceRoot,
        resolvedPath: contained.realTargetPath,
      });
    const read = Effect.fn("WorkspaceFileSystem.boundedRead")(function* (maxBytes: number) {
      const body = yield* Effect.tryPromise({
        try: () =>
          descendVerified(
            contained.realWorkspaceRoot,
            contained.realTargetPath,
            pinDirectories,
            (child, canonicalTarget) => readVerifiedBytes(child, canonicalTarget, maxBytes),
          ),
        catch: (cause) => asBoundedOperation(cause, "read", input, contained.realTargetPath),
      });
      if (body === null) return yield* escaped();
      if (!(body instanceof Uint8Array)) {
        return yield* new WorkspaceFileTooLargeError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          maxBytes,
          byteSize: body.tooLarge,
        });
      }
      return body;
    });
    const commitBytes = (body: Uint8Array, exclusive: boolean) =>
      Effect.tryPromise({
        try: (signal) =>
          withFileLock(
            contained.realTargetPath,
            () =>
              writeFromVerifiedParent(
                contained.realWorkspaceRoot,
                contained.realTargetPath,
                body,
                pinDirectories,
                exclusive,
              ),
            signal,
          ),
        catch: (cause) => asBoundedOperation(cause, "write-file", input, contained.realTargetPath),
      });
    const write = Effect.fn("WorkspaceFileSystem.boundedWrite")(function* (body: Uint8Array) {
      const written = yield* commitBytes(body, false);
      if (written === null) return yield* escaped();
      if (written !== "exists" && written.created) yield* workspaceEntries.refresh(input.cwd);
    });
    const create = Effect.fn("WorkspaceFileSystem.boundedCreate")(function* (body: Uint8Array) {
      const written = yield* commitBytes(body, true);
      if (written === "exists") {
        return yield* new WorkspaceFileAlreadyExistsError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
        });
      }
      if (written === null) return yield* escaped();
      if (written.created) yield* workspaceEntries.refresh(input.cwd);
    });
    return { read, write, create };
  });

  return WorkspaceFileSystem.of({
    getMetadata,
    readFile,
    containWriteTarget,
    openBoundedBytes,
    writeFile,
  });
});

export const layer = Layer.effect(WorkspaceFileSystem, make);
