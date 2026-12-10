import { CheckpointRef } from "@exodus/contracts/protocol/identity";
import { CHECKPOINT_DIFF_TRUNCATED_MARKER, type VcsError } from "@exodus/contracts/workspace";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { parseGitmodulesPaths } from "../../files/fs/WorkspaceFolders.ts";
import type * as VcsDriver from "./driver/VcsDriver.ts";

export const CHECKPOINT_REFS_PREFIX = "refs/exodus/checkpoints";
export const LEGACY_CHECKPOINT_REF_PREFIXES = [
  "refs/t3/checkpoints/",
  "refs/t3/orchestration-v2/checkpoints/",
] as const;

// Windows limits a command line to 32,767 characters; reserve headroom for git arguments.
const MAX_PATHSPEC_CHARS = 24_000;

export type CheckpointStatus = "ready" | "missing" | "stale" | "error";

export interface ScopeFolderRef {
  readonly id: string;
  readonly cwd: string;
}

export interface TurnDiffFileSummary {
  readonly path: string;
  readonly previousPath?: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface TurnDiffFileEntry {
  readonly path: string;
  readonly kind: "modified";
  readonly additions: number;
  readonly deletions: number;
}

export const scopeRefWith = (crypto: Digest.Digest["Service"], scopeId: string, name: string) =>
  crypto.digest(Digest.sha256, new TextEncoder().encode(scopeId)).pipe(
    Effect.orDie,
    Effect.map((digest) => {
      const scopeKey = Hex.encode(digest).slice(0, 32);
      return CheckpointRef.make(`${CHECKPOINT_REFS_PREFIX}/${Base64Url.encode(scopeKey)}/${name}`);
    }),
  );

export const checkpointRefForScopeOrdinal = Effect.fn(
  "GitTurnCheckpointService.checkpointRefForScopeOrdinal",
)(function* (input: { readonly scopeId: string; readonly ordinalWithinScope: number }) {
  return yield* scopeRefWith(
    yield* Digest.Digest,
    input.scopeId,
    `ordinal/${input.ordinalWithinScope}`,
  );
});

export const nestedScopePaths = Effect.fn("GitTurnCheckpointService.nestedScopePaths")(function* <
  Id extends string,
>(scopes: ReadonlyArray<{ readonly id: Id; readonly cwd: string }>) {
  if (scopes.length < 2) return new Map<Id, ReadonlyArray<string>>();
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = yield* Effect.forEach(scopes, (scope) =>
    fileSystem.realPath(scope.cwd).pipe(
      Effect.orElseSucceed(() => path.resolve(scope.cwd)),
      Effect.map((cwd) => ({ id: scope.id, cwd })),
    ),
  );
  const nested = new Map<Id, ReadonlyArray<string>>();
  for (const outer of resolved) {
    const children = new Set<string>();
    for (const inner of resolved) {
      if (inner.id === outer.id) continue;
      const relative = path.relative(outer.cwd, inner.cwd);
      if (
        relative !== "" &&
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      ) {
        children.add(relative.split(path.sep).join("/"));
      }
    }
    if (children.size === 0) continue;
    const submodules = new Set(
      parseGitmodulesPaths(
        yield* fileSystem
          .readFileString(path.join(outer.cwd, ".gitmodules"))
          .pipe(Effect.orElseSucceed(() => "")),
      ),
    );
    const excluded = [...children].filter((relative) => !submodules.has(relative));
    if (excluded.length > 0) nested.set(outer.id, excluded);
  }
  return nested;
});

export function parseTurnDiffFilesFromNumstat(numstat: string): ReadonlyArray<TurnDiffFileSummary> {
  const records = numstat.split("\0");
  const files: TurnDiffFileSummary[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    const counts = /^(\d+|-)\t(\d+|-)\t/.exec(record);
    if (!counts) continue;
    let filePath = record.slice(counts[0].length);
    let previousPath: string | undefined;
    if (filePath.length === 0) {
      previousPath = records[index + 1];
      filePath = records[index + 2] ?? "";
      index += 2;
    }
    if (filePath.length === 0) continue;
    files.push({
      path: filePath,
      ...(previousPath === undefined ? {} : { previousPath }),
      additions: counts[1] === "-" ? 0 : Number(counts[1]),
      deletions: counts[2] === "-" ? 0 : Number(counts[2]),
    });
  }
  return files.toSorted((left, right) => left.path.localeCompare(right.path));
}

const isGitImport = (
  file: TurnDiffFileSummary,
  authoredPaths: ReadonlySet<string> | null,
): boolean =>
  authoredPaths !== null &&
  !authoredPaths.has(file.path) &&
  (file.previousPath === undefined || !authoredPaths.has(file.previousPath));

function batchFilePaths(files: ReadonlyArray<TurnDiffFileSummary>): Array<Array<string>> {
  const batches: Array<Array<string>> = [];
  let batch: Array<string> = [];
  let length = 0;
  for (const file of files) {
    const paths = file.previousPath === undefined ? [file.path] : [file.previousPath, file.path];
    const cost = paths.reduce((sum, entry) => sum + entry.length + 16, 0);
    if (batch.length > 0 && length + cost > MAX_PATHSPEC_CHARS) {
      batches.push(batch);
      batch = [];
      length = 0;
    }
    batch.push(...paths);
    length += cost;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export const summarizeCheckpointDiffFiles = Effect.fn(
  "GitTurnCheckpointService.summarizeCheckpointDiffFiles",
)(function* (
  port: Pick<
    VcsDriver.VcsCheckpointOps,
    "hasCheckpointRef" | "diffCheckpoints" | "listAuthoredPaths"
  >,
  input: {
    readonly cwd: string;
    readonly fromCheckpointRef: CheckpointRef;
    readonly toCheckpointRef: CheckpointRef;
    readonly excludePaths?: ReadonlyArray<string>;
  },
) {
  const previousExists = yield* port
    .hasCheckpointRef({ cwd: input.cwd, checkpointRef: input.fromCheckpointRef })
    .pipe(Effect.orElseSucceed(() => false));
  if (!previousExists) {
    return { files: [] as ReadonlyArray<TurnDiffFileEntry>, summaryFailed: false };
  }
  const refs = {
    cwd: input.cwd,
    fromCheckpointRef: input.fromCheckpointRef,
    toCheckpointRef: input.toCheckpointRef,
  };
  const files = yield* Effect.all([
    port.diffCheckpoints({
      ...refs,
      fallbackFromToHead: false,
      ignoreWhitespace: false,
      format: "numstat",
      ...(input.excludePaths === undefined ? {} : { excludePaths: input.excludePaths }),
    }),
    port.listAuthoredPaths(refs).pipe(Effect.orElseSucceed(() => null)),
  ]).pipe(
    Effect.map(([diff, authored]) =>
      parseTurnDiffFilesFromNumstat(diff)
        .filter((file) => !isGitImport(file, authored))
        .map((file): TurnDiffFileEntry => ({
          path: file.path,
          kind: "modified",
          additions: file.additions,
          deletions: file.deletions,
        })),
    ),
    Effect.orElseSucceed(() => null),
  );
  return { files: files ?? [], summaryFailed: files === null };
});

export const patchBetweenCheckpoints = Effect.fn(
  "GitTurnCheckpointService.patchBetweenCheckpoints",
)(function* (
  port: Pick<VcsDriver.VcsCheckpointOps, "diffCheckpoints" | "listAuthoredPaths">,
  input: {
    readonly cwd: string;
    readonly fromCheckpointRef: CheckpointRef;
    readonly toCheckpointRef: CheckpointRef;
    readonly ignoreWhitespace: boolean;
    readonly excludePaths?: ReadonlyArray<string>;
    readonly maxOutputBytes: number;
  },
): Effect.fn.Return<string, VcsError> {
  const refs = {
    cwd: input.cwd,
    fromCheckpointRef: input.fromCheckpointRef,
    toCheckpointRef: input.toCheckpointRef,
  };
  const authored = yield* port.listAuthoredPaths(refs).pipe(Effect.orElseSucceed(() => null));
  const files =
    authored === null
      ? []
      : yield* port
          .diffCheckpoints({
            ...refs,
            fallbackFromToHead: false,
            ignoreWhitespace: input.ignoreWhitespace,
            format: "numstat",
            ...(input.excludePaths === undefined ? {} : { excludePaths: input.excludePaths }),
          })
          .pipe(
            Effect.map(parseTurnDiffFilesFromNumstat),
            Effect.orElseSucceed(() => []),
          );
  const retained = files.filter((file) => !isGitImport(file, authored));
  const batches = retained.length === files.length ? [undefined] : batchFilePaths(retained);
  let diff = "";
  let remaining = input.maxOutputBytes;
  for (const filePaths of batches) {
    const patch = yield* port.diffCheckpoints({
      ...refs,
      fallbackFromToHead: false,
      ignoreWhitespace: input.ignoreWhitespace,
      ...(input.excludePaths === undefined ? {} : { excludePaths: input.excludePaths }),
      ...(filePaths === undefined ? {} : { filePaths }),
      maxOutputBytes: remaining + 1,
    });
    diff += patch;
    const patchBytes = Buffer.byteLength(patch);
    if (patchBytes > remaining) {
      diff =
        new TextDecoder().decode(
          Buffer.from(diff).subarray(
            0,
            Math.max(0, input.maxOutputBytes - Buffer.byteLength(CHECKPOINT_DIFF_TRUNCATED_MARKER)),
          ),
          { stream: true },
        ) + CHECKPOINT_DIFF_TRUNCATED_MARKER;
      break;
    }
    remaining -= patchBytes;
  }
  return diff;
});
