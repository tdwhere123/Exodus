import type { PlatformError } from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

const MAX_FULL_HASH_BYTES = 4 * 1024 * 1024;
const MAX_DIR_ENTRIES = 256;
const MAX_DIR_HASH_BYTES = 4 * 1024 * 1024;
const TEXT_ENCODER = new TextEncoder();
const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export interface WorktreePathGitState {
  readonly tracked: boolean;
  readonly staged: boolean;
  readonly unstaged: boolean;
  readonly untracked: boolean;
  readonly conflicted: boolean;
  readonly intentToAdd: boolean;
  readonly submoduleState: string;
  readonly indexMode: string;
  readonly indexOid: string;
  readonly worktreeMode: string;
  readonly worktreeCode: string;
  readonly conflictMeta?: string | undefined;
}

export interface ParsedPorcelainV2WorktreeStates {
  readonly headOid: string | null;
  readonly entries: Map<string, WorktreePathGitState>;
}

function normalizeOid(oid: string): string {
  return /^0+$/.test(oid) ? "" : oid;
}

function mergeUntracked(existing: WorktreePathGitState | undefined): WorktreePathGitState {
  if (existing) {
    return {
      ...existing,
      unstaged: true,
      untracked: true,
      worktreeCode: "?",
    };
  }
  return {
    tracked: false,
    staged: false,
    unstaged: true,
    untracked: true,
    conflicted: false,
    intentToAdd: false,
    submoduleState: "N...",
    indexMode: "000000",
    indexOid: "",
    worktreeMode: "000000",
    worktreeCode: "?",
  };
}

/**
 * Single semantic authority for parsing `git status --porcelain=2 --branch -z` into
 * rename-invariant per-path Git state, shared by status reads and discard verification.
 */
export function parsePorcelainV2WorktreeStates(stdout: string): ParsedPorcelainV2WorktreeStates {
  let headOid: string | null = null;
  const entries = new Map<string, WorktreePathGitState>();
  const records = stdout.split("\0");

  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    if (!record) continue;
    if (record === "# branch.oid (initial)") {
      headOid = null;
      continue;
    }
    if (record.startsWith("# branch.oid ")) {
      const value = record.slice("# branch.oid ".length).trim();
      headOid = value.length > 0 && value !== "(initial)" ? value : null;
      continue;
    }
    if (record.startsWith("# ")) continue;

    if (record.startsWith("1 ")) {
      const fields = record.split(" ");
      const xy = fields[1] ?? "..";
      const sub = fields[2] ?? "N...";
      const mI = fields[4] ?? "000000";
      const mW = fields[5] ?? "000000";
      const hI = normalizeOid(fields[7] ?? "");
      const filePath = fields.slice(8).join(" ");
      if (!filePath) continue;
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";
      const existing = entries.get(filePath);
      const next: WorktreePathGitState = {
        tracked: true,
        staged: x !== ".",
        unstaged: y !== "." || existing?.untracked === true,
        untracked: existing?.untracked === true,
        conflicted: false,
        intentToAdd: x === "." && y === "A",
        submoduleState: sub,
        indexMode: mI,
        indexOid: hI,
        worktreeMode: mW,
        worktreeCode: existing?.untracked === true ? "?" : y,
      };
      entries.set(filePath, next);
      continue;
    }

    if (record.startsWith("2 ")) {
      const fields = record.split(" ");
      const xy = fields[1] ?? "..";
      const sub = fields[2] ?? "N...";
      const mI = fields[4] ?? "000000";
      const mW = fields[5] ?? "000000";
      const hI = normalizeOid(fields[7] ?? "");
      const filePath = fields.slice(9).join(" ");
      const origPath = records[++index];
      if (!filePath) continue;
      const x = xy[0] ?? ".";
      const y = xy[1] ?? ".";
      const existing = entries.get(filePath);
      entries.set(filePath, {
        tracked: true,
        staged: x !== ".",
        unstaged: y !== "." || existing?.untracked === true,
        untracked: existing?.untracked === true,
        conflicted: false,
        intentToAdd: false,
        submoduleState: sub,
        indexMode: mI,
        indexOid: hI,
        worktreeMode: mW,
        worktreeCode: existing?.untracked === true ? "?" : y,
      });
      if (origPath && xy.includes("R")) {
        const existingOrig = entries.get(origPath);
        if (!existingOrig || !existingOrig.tracked) {
          entries.set(origPath, {
            tracked: true,
            staged: x === "R",
            unstaged: y === "R" || existingOrig?.untracked === true,
            untracked: existingOrig?.untracked === true,
            conflicted: false,
            intentToAdd: false,
            submoduleState: "N...",
            indexMode: "000000",
            indexOid: "",
            worktreeMode: "000000",
            worktreeCode: existingOrig?.untracked === true ? "?" : ".",
          });
        }
      }
      continue;
    }

    if (record.startsWith("u ")) {
      const fields = record.split(" ");
      const xy = fields[1] ?? "UU";
      const sub = fields[2] ?? "N...";
      const m1 = fields[3] ?? "000000";
      const m2 = fields[4] ?? "000000";
      const m3 = fields[5] ?? "000000";
      const mW = fields[6] ?? "000000";
      const h1 = normalizeOid(fields[7] ?? "");
      const h2 = normalizeOid(fields[8] ?? "");
      const h3 = normalizeOid(fields[9] ?? "");
      const filePath = fields.slice(10).join(" ");
      if (!filePath) continue;
      entries.set(filePath, {
        tracked: true,
        staged: true,
        unstaged: true,
        untracked: false,
        conflicted: true,
        intentToAdd: false,
        submoduleState: sub,
        indexMode: "000000",
        indexOid: "",
        worktreeMode: mW,
        worktreeCode: xy,
        conflictMeta: `${xy}:${m1}:${m2}:${m3}:${h1}:${h2}:${h3}`,
      });
      continue;
    }

    if (record.startsWith("? ")) {
      const filePath = record.slice(2);
      if (!filePath) continue;
      entries.set(filePath, mergeUntracked(entries.get(filePath)));
    }
  }

  return { headOid, entries };
}

function sha256Hex(digest: Digest.Digest["Service"], data: Uint8Array) {
  return digest.digest(Digest.sha256, data).pipe(Effect.map(Hex.encode));
}

function isNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as {
    readonly reason?: { readonly _tag?: string };
    readonly code?: string;
  };
  return (
    candidate.reason?._tag === "NotFound" ||
    candidate.code === "ENOENT" ||
    candidate.code === "ENOTDIR"
  );
}

type WorktreeEntryFingerprint =
  | "missing"
  | readonly ["symlink", string]
  | readonly ["file", number, number, string]
  | readonly ["dir", ReadonlyArray<readonly [string, WorktreeEntryFingerprint]>, boolean, number]
  | readonly ["other", string];

const fingerprintSingleEntry = Effect.fn("GitVcsDriver.fingerprintSingleEntry")(function* (
  deps: {
    readonly fileSystem: FileSystem.FileSystem;
    readonly path: Path.Path;
    readonly digest: Digest.Digest["Service"];
  },
  absolutePath: string,
  budget: { entries: number; bytes: number; truncated: boolean; omittedCount: number },
): Effect.fn.Return<WorktreeEntryFingerprint, PlatformError> {
  const statResult = yield* deps.fileSystem.lstat(absolutePath).pipe(
    Effect.map((info) => ({ found: true as const, info })),
    Effect.catchIf(isNotFoundError, () => Effect.succeed({ found: false as const })),
  );
  if (!statResult.found) return "missing" as const;

  const { info } = statResult;
  if (info.type === "SymbolicLink") {
    const target = yield* deps.fileSystem.readLink(absolutePath);
    return ["symlink", target] as const;
  }

  if (info.type === "File") {
    const size = Number(info.size);
    const mode = info.mode & 0o777;
    if (size <= MAX_FULL_HASH_BYTES && budget.bytes + size <= MAX_DIR_HASH_BYTES) {
      const bytes = yield* deps.fileSystem.readFile(absolutePath);
      budget.bytes += bytes.byteLength;
      const hash = yield* sha256Hex(deps.digest, bytes);
      return ["file", mode, size, hash] as const;
    }
    // A partial fingerprint must never authorize destructive worktree edits.
    budget.truncated = true;
    return ["other", "too large"] as const;
  }

  if (info.type === "Directory") {
    const names = (yield* deps.fileSystem.readDirectory(absolutePath)).toSorted((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const children: Array<readonly [string, WorktreeEntryFingerprint]> = [];
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      if (budget.entries >= MAX_DIR_ENTRIES) {
        budget.truncated = true;
        budget.omittedCount += names.length - i;
        break;
      }
      budget.entries += 1;
      const childFingerprint = yield* fingerprintSingleEntry(
        deps,
        deps.path.join(absolutePath, name),
        budget,
      );
      children.push([name, childFingerprint]);
    }
    return ["dir", children, budget.truncated, budget.omittedCount] as const;
  }

  return ["other", info.type] as const;
});

/**
 * Computes a deterministic digest capturing HEAD commit identity, index entry state,
 * porcelain status flags, and current working-tree bytes/metadata for one path.
 */
export const computeWorktreePathStateDigest = Effect.fn(
  "GitVcsDriver.computeWorktreePathStateDigest",
)(function* (deps: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly digest: Digest.Digest["Service"];
  readonly worktreeRoot: string;
  readonly filePath: string;
  readonly headOid: string | null;
  readonly state: WorktreePathGitState;
}) {
  const cleanRelPath = deps.filePath.endsWith("/") ? deps.filePath.slice(0, -1) : deps.filePath;
  const absolutePath = deps.path.resolve(deps.worktreeRoot, cleanRelPath);
  const budget = { entries: 0, bytes: 0, truncated: false, omittedCount: 0 };
  const worktreeEntry = yield* fingerprintSingleEntry(deps, absolutePath, budget);
  if (budget.truncated) return undefined;
  const canonicalPayload = yield* encodeFingerprint([
    "v1",
    deps.headOid,
    deps.state.tracked,
    deps.state.staged,
    deps.state.unstaged,
    deps.state.untracked,
    deps.state.conflicted,
    deps.state.intentToAdd,
    deps.state.submoduleState,
    deps.state.indexMode,
    deps.state.indexOid,
    deps.state.worktreeMode,
    deps.state.worktreeCode,
    deps.state.conflictMeta ?? null,
    worktreeEntry,
  ]);
  const fullHex = yield* sha256Hex(deps.digest, TEXT_ENCODER.encode(canonicalPayload));
  return fullHex.slice(0, 32);
});

export const worktreeStateDigests = Effect.fn("GitVcsDriver.worktreeStateDigests")(function* (
  {
    fileSystem,
    path,
    digest,
    worktreeRoot,
  }: Pick<
    Parameters<typeof computeWorktreePathStateDigest>[0],
    "fileSystem" | "path" | "digest" | "worktreeRoot"
  >,
  statusStdout: string,
) {
  const parsedWorktreeStates = parsePorcelainV2WorktreeStates(statusStdout);
  const stateDigestEntries = yield* Effect.forEach(
    Array.from(parsedWorktreeStates.entries.entries()),
    ([filePath, state]) =>
      computeWorktreePathStateDigest({
        fileSystem,
        path,
        digest,
        worktreeRoot,
        filePath,
        headOid: parsedWorktreeStates.headOid,
        state,
      }).pipe(
        Effect.map((stateDigest) => [filePath, stateDigest] as const),
        Effect.orElseSucceed(() => [filePath, undefined] as const),
      ),
    { concurrency: 16 },
  );
  const stateDigests = new Map<string, string>();
  for (const [filePath, stateDigest] of stateDigestEntries) {
    if (stateDigest !== undefined) stateDigests.set(filePath, stateDigest);
  }
  return stateDigests;
});
