// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Schema from "effect/Schema";

const noFollow = NodeFS.constants.O_NOFOLLOW ?? 0;

export class ContentRevisionReadError extends Schema.TaggedError<ContentRevisionReadError>()(
  "ContentRevisionReadError",
  { cause: Schema.Defect() },
) {}

export class WorkspaceFileConflictError extends Schema.TaggedError<WorkspaceFileConflictError>()(
  "WorkspaceFileConflictError",
  {
    relativePath: Schema.String,
    digest: Schema.NullOr(Schema.String),
    mtimeNs: Schema.NullOr(Schema.String),
    byteSize: Schema.NullOr(Schema.Number),
    exists: Schema.Boolean,
  },
) {}

export interface FileContentRevision {
  readonly digest: string;
  readonly mtimeNs: string;
  readonly byteSize: number;
}

const tails = new Map<string, Promise<unknown>>();

/** Serializes check-and-write for one absolute path inside this process. */
export const withFileLock = <A>(
  key: string,
  run: () => Promise<A>,
  signal?: AbortSignal,
): Promise<A> => {
  const previous = tails.get(key) ?? Promise.resolve();
  const result = previous.then(() => {
    signal?.throwIfAborted();
    return run();
  });
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, settled);
  void settled.then(() => {
    if (tails.get(key) === settled) tails.delete(key);
  });
  return result;
};

const sameInode = (left: NodeFS.BigIntStats, right: NodeFS.BigIntStats) =>
  left.dev === right.dev && left.ino === right.ino;

/** Hash of the on-disk bytes. Symlinks and missing paths return undefined. */
export const readContentRevision = async (
  absolutePath: string,
): Promise<FileContentRevision | undefined> => {
  let named: NodeFS.BigIntStats;
  try {
    named = await NodeFSP.lstat(absolutePath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!named.isFile() || named.isSymbolicLink()) return undefined;
  const handle = await NodeFSP.open(absolutePath, NodeFS.constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.isSymbolicLink() || !opened.isFile() || !sameInode(named, opened)) return undefined;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead <= 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return {
      digest: hash.digest("hex"),
      mtimeNs: opened.mtimeNs.toString(),
      byteSize: Number(opened.size),
    };
  } finally {
    await handle.close();
  }
};

export type VerifiedWriteResult =
  | { readonly created: boolean; readonly contents: string | Uint8Array }
  | "exists"
  | null;

export interface CommitWorkspaceWriteInput {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly contents: string;
  readonly signal?: AbortSignal;
  readonly expectedDigest?: string | undefined;
  readonly expectedMtimeNs?: string | undefined;
  readonly expectedAbsent?: boolean | undefined;
  readonly forceOverwrite?: boolean | undefined;
  readonly write: (contents: string) => Promise<VerifiedWriteResult>;
}

export type CommitWorkspaceWriteResult =
  | {
      readonly kind: "written";
      readonly created: boolean;
      readonly revision: FileContentRevision;
    }
  | { readonly kind: "rejected" }
  | { readonly kind: "conflict"; readonly conflict: WorkspaceFileConflictError };

const conflict = (
  relativePath: string,
  revision: FileContentRevision | undefined,
  exists = revision !== undefined,
): CommitWorkspaceWriteResult => ({
  kind: "conflict",
  conflict: new WorkspaceFileConflictError({
    relativePath,
    digest: revision?.digest ?? null,
    mtimeNs: revision?.mtimeNs ?? null,
    byteSize: revision?.byteSize ?? null,
    exists,
  }),
});

export const commitWorkspaceWrite = (
  input: CommitWorkspaceWriteInput,
): Promise<CommitWorkspaceWriteResult> =>
  withFileLock(
    input.absolutePath,
    async () => {
      const expects =
        input.forceOverwrite !== true &&
        (input.expectedDigest !== undefined || input.expectedMtimeNs !== undefined);
      let named: NodeFS.BigIntStats | undefined;
      try {
        named = await NodeFSP.lstat(input.absolutePath, { bigint: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (named?.isSymbolicLink()) return { kind: "rejected" };
      const hasCasPrecondition =
        input.expectedDigest !== undefined ||
        input.expectedMtimeNs !== undefined ||
        input.expectedAbsent === true;
      if (input.forceOverwrite !== true && !hasCasPrecondition) {
        return conflict(
          input.relativePath,
          named?.isFile() === true ? await readContentRevision(input.absolutePath) : undefined,
          named !== undefined,
        );
      }
      if (input.expectedAbsent === true && named !== undefined) {
        return conflict(input.relativePath, await readContentRevision(input.absolutePath), true);
      }
      if (expects) {
        const revision =
          named?.isFile() === true ? await readContentRevision(input.absolutePath) : undefined;
        const digestMismatch =
          input.expectedDigest !== undefined && revision?.digest !== input.expectedDigest;
        const mtimeMismatch =
          input.expectedMtimeNs !== undefined && revision?.mtimeNs !== input.expectedMtimeNs;
        if (revision === undefined || digestMismatch || mtimeMismatch) {
          return conflict(input.relativePath, revision);
        }
      }
      input.signal?.throwIfAborted();
      const written = await input.write(input.contents);
      if (written === "exists") {
        return conflict(input.relativePath, await readContentRevision(input.absolutePath), true);
      }
      if (written === null) return { kind: "rejected" };
      const revision = await readContentRevision(input.absolutePath);
      // External writers do not participate in withFileLock. Compare the exact
      // output (including any retained BOM) before attributing a path revision.
      if (
        revision === undefined ||
        revision.byteSize !== Buffer.byteLength(written.contents) ||
        revision.digest !== NodeCrypto.hash("sha256", written.contents, "hex")
      ) {
        return conflict(input.relativePath, revision);
      }
      return { kind: "written", created: written.created, revision };
    },
    input.signal,
  );
