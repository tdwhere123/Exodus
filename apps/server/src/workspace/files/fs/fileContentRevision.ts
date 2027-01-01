// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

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
  maxBytes?: number,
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
    if (maxBytes !== undefined && opened.size > BigInt(maxBytes)) return undefined;
    const hash = NodeCrypto.createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    let position = 0;
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead <= 0) break;
      if (maxBytes !== undefined && position + bytesRead > maxBytes) return undefined;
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

// Internal narrowing only. The future reviewed-task caller must supply the
// exact trusted, read-only decision/scope check on the same Host SqlClient.
// Never accepted in a public file-write input.
export interface ReviewedExistingFileAuthority {
  readonly sql: SqlClient.SqlClient;
  readonly authorizeInTx: Effect.Effect<boolean, SqlError, SqlClient.SqlClient>;
}

export const REVIEWED_EXISTING_MAX_BYTES = 256 * 1_024;

export interface CommitWorkspaceWriteInput {
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly contents: string;
  readonly signal?: AbortSignal;
  readonly expectedDigest?: string | undefined;
  readonly expectedMtimeNs?: string | undefined;
  readonly expectedAbsent?: boolean | undefined;
  readonly forceOverwrite?: boolean | undefined;
  readonly reviewedExistingAuthority?: ReviewedExistingFileAuthority | undefined;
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

const commitLocked = async (
  input: CommitWorkspaceWriteInput,
): Promise<CommitWorkspaceWriteResult> => {
  if (
    input.reviewedExistingAuthority !== undefined &&
    (input.forceOverwrite === true ||
      input.expectedAbsent === true ||
      input.expectedDigest === undefined ||
      !/^[a-f0-9]{64}$/.test(input.expectedDigest))
  )
    return { kind: "rejected" };
  const readCurrent = () =>
    readContentRevision(
      input.absolutePath,
      input.reviewedExistingAuthority === undefined ? undefined : REVIEWED_EXISTING_MAX_BYTES,
    );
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
      named?.isFile() === true ? await readCurrent() : undefined,
      named !== undefined,
    );
  }
  if (input.expectedAbsent === true && named !== undefined) {
    return conflict(input.relativePath, await readCurrent(), true);
  }
  if (expects) {
    const revision = named?.isFile() === true ? await readCurrent() : undefined;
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
    return conflict(input.relativePath, await readCurrent(), true);
  }
  if (written === null) return { kind: "rejected" };
  const revision = await readCurrent();
  // External writers do not participate in withFileLock. Compare the exact
  // output (including any retained BOM) before attributing a path revision.
  if (
    revision === undefined ||
    revision.byteSize !== Buffer.byteLength(written.contents) ||
    revision.digest !== NodeCrypto.hash("sha256", written.contents, "hex")
  ) {
    // After a physical write, a mismatch is not proof of a no-effect CAS
    // conflict. Reviewed callers must treat this failure as uncertain.
    if (input.reviewedExistingAuthority !== undefined)
      throw new Error("Reviewed write result could not be verified");
    return conflict(input.relativePath, revision);
  }
  return { kind: "written", created: written.created, revision };
};

export const commitWorkspaceWrite = (
  input: CommitWorkspaceWriteInput,
): Promise<CommitWorkspaceWriteResult> =>
  withFileLock(
    input.absolutePath,
    () => {
      const reviewed = input.reviewedExistingAuthority;
      if (reviewed === undefined) return commitLocked(input);
      // Do not hold the SQLite transaction while waiting for the file lock.
      // With the Host's BEGIN IMMEDIATE transaction, a grant change and this
      // bounded write are ordered. The authority check only narrows a write
      // whose caller is already authorized; it grants no access itself.
      return Effect.runPromise(
        reviewed.sql
          .withTransaction(
            Effect.gen(function* () {
              if (!(yield* reviewed.authorizeInTx)) return { kind: "rejected" } as const;
              // Once I/O starts, do not release the transaction before its promise
              // settles. The existing cancellation signal is checked before effects.
              return yield* Effect.promise(() => commitLocked(input)).pipe(Effect.uninterruptible);
            }),
          )
          .pipe(Effect.provideService(SqlClient.SqlClient, reviewed.sql)),
        input.signal === undefined ? undefined : { signal: input.signal },
      );
    },
    input.signal,
  );
