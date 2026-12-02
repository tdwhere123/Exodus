import { parseDiffFilePaths } from "@exodus/source-control-core/server/diffFileRevisions";
import {
  PullRequestOperationError,
  type PullRequestDiffFileContentsInput,
  type PullRequestDiffFileContentsResult,
  type PullRequestDiffInput,
  type PullRequestDiffResult,
  type PullRequestRef,
  type PullRequestSummary,
} from "@exodus/contracts/workspace";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Scope from "effect/Scope";
import {
  type ProviderDiffFilePaths,
  type PullRequestProviderError,
} from "@exodus/source-control-core/server/PullRequestProvider";
import { observeRead } from "./PullRequestServiceShared.ts";
import {
  type CredentialRef,
  type PullRequestError,
  type SupportedProject,
} from "../pullRequestTypes.ts";

const DIFF_CACHE_TTL = Duration.seconds(60);
const COMMIT_DIFF_CACHE_TTL = Duration.minutes(10);
const DIFF_STALE_WINDOW = Duration.minutes(10);
const DIFF_SWEEP_INTERVAL = Duration.minutes(1);
const DIFF_CACHE_CAPACITY = 128;
const DIFF_CACHE_PATCH_BUDGET_BYTES = 32 * 1024 * 1024;

const canCacheDiff = (value: PullRequestDiffResult) =>
  value.patch.length * 2 <= DIFF_CACHE_PATCH_BUDGET_BYTES;

export const diffCacheEvictions = (
  entries: Iterable<readonly [string, PullRequestDiffResult]>,
) => {
  let bytes = 0;
  const evictions: string[] = [];
  for (const [key, value] of Array.from(entries).toReversed()) {
    const size = value.patch.length * 2;
    if (bytes + size > DIFF_CACHE_PATCH_BUDGET_BYTES) {
      evictions.push(key);
    } else {
      bytes += size;
    }
  }
  return evictions;
};

const makeStaleDiff = (armDiffSweep: () => void) => {
  const staleMs = Duration.toMillis(DIFF_STALE_WINDOW);
  const held = new Map<string, { readonly at: number; readonly value: PullRequestDiffResult }>();
  const record = (key: string, value: PullRequestDiffResult) =>
    Effect.map(Clock.currentTimeMillis, (at) => {
      held.delete(key);
      if (!canCacheDiff(value)) return;
      if (held.size >= DIFF_CACHE_CAPACITY) {
        const oldest = held.keys().next().value;
        if (oldest !== undefined) held.delete(oldest);
      }
      held.set(key, { at, value });
      for (const evicted of diffCacheEvictions(
        Array.from(held, ([heldKey, snapshot]) => [heldKey, snapshot.value] as const),
      )) {
        held.delete(evicted);
      }
      armDiffSweep();
    });
  const revalidate = <E>(read: Effect.Effect<PullRequestDiffResult, E>, runFork: (effect: Effect.Effect<void>) => unknown) =>
    Effect.context<never>().pipe(
      Effect.flatMap((caller) =>
        Effect.sync(() => runFork(Effect.ignore(read).pipe(Effect.provideContext(caller)))),
      ),
    );
  const serve = <E>(
    key: string,
    read: Effect.Effect<PullRequestDiffResult, E>,
    runFork: (effect: Effect.Effect<void>) => unknown,
  ) => {
    const recorded = read.pipe(Effect.tap((value) => record(key, value)));
    return Effect.flatMap(Clock.currentTimeMillis, (now) => {
      const snapshot = held.get(key);
      if (snapshot === undefined || now - snapshot.at > staleMs) return recorded;
      return revalidate(recorded, runFork).pipe(Effect.as(snapshot.value));
    });
  };
  const dropExpired = Effect.map(Clock.currentTimeMillis, (now) => {
    for (const [key, snapshot] of held) {
      if (now - snapshot.at > staleMs) held.delete(key);
    }
    return held.size;
  });
  return { serve, dropExpired };
};

export type PullRequestDiffSweepInput = {
  readonly requireProject: (ref: PullRequestRef) => Effect.Effect<SupportedProject, PullRequestError>;
  readonly toPullRequestError: (
    operation: string,
  ) => (error: PullRequestProviderError) => PullRequestError;
  readonly refCacheKey: (ref: CredentialRef) => string;
  readonly refOfCacheKey: (key: string) => PullRequestRef;
  readonly lastGoodSummaryPeek: (key: string) => PullRequestSummary | undefined;
  readonly credentialCached: <I extends PullRequestRef, Args extends ReadonlyArray<unknown>, A, E>(
    read: (value: I, ...args: Args) => Effect.Effect<A, E>,
  ) => (value: I, ...args: Args) => Effect.Effect<A, E | PullRequestError>;
  readonly clock: Clock.Clock;
  readonly runFork: (effect: Effect.Effect<void>) => unknown;
  readonly scope: Scope.Scope;
};

export const pullRequestDiffSweepInput = Context.Reference<PullRequestDiffSweepInput>(
  "@exodus/server/workspace/source-control/pull-request/core/service/PullRequestDiffSweep/input",
  {
    defaultValue: () => {
      throw new Error("PullRequestDiffSweep input missing");
    },
  },
);

export const makePullRequestDiffSweep = Effect.gen(function* () {
    const input = yield* pullRequestDiffSweepInput;
    const diffUncached = (diffInput: PullRequestDiffInput) =>
      input.requireProject(diffInput).pipe(
        Effect.flatMap((project) =>
          diffInput.path !== undefined && project.api.capabilities.withheldFileDiff !== true
            ? Effect.fail(
                new PullRequestOperationError({
                  operation: "diff",
                  detail: "This host cannot read one file of a change request's diff.",
                }),
              )
            : project.api.capabilities.diff
              ? project.api
                  .getDiff({
                    cwd: project.project.workspaceRoot,
                    repository: project.repository,
                    host: project.host,
                    number: diffInput.number,
                    ...(diffInput.path === undefined ? {} : { path: diffInput.path }),
                    ...(diffInput.cursor === undefined ? {} : { cursor: diffInput.cursor }),
                    ...(diffInput.commit === undefined ? {} : { commit: diffInput.commit }),
                  })
                  .pipe(Effect.mapError(input.toPullRequestError("diff")))
              : Effect.fail(
                  new PullRequestOperationError({
                    operation: "diff",
                    detail: "This host cannot provide a diff for a change request.",
                  }),
                ),
        ),
      );

    const readDiffFileContents = (contentsInput: PullRequestDiffFileContentsInput) =>
      input.requireProject(contentsInput).pipe(
        Effect.flatMap((project) => {
          const read = project.api.getDiffFileContents;
          return project.api.capabilities.diff && read
            ? read({
                cwd: project.project.workspaceRoot,
                repository: project.repository,
                host: project.host,
                number: contentsInput.number,
                ...(contentsInput.commit === undefined ? {} : { commit: contentsInput.commit }),
                changeType: contentsInput.changeType,
                oldPath: contentsInput.oldPath,
                newPath: contentsInput.newPath,
              }).pipe(Effect.mapError(input.toPullRequestError("diffFileContents")))
            : Effect.fail(
                new PullRequestOperationError({
                  operation: "diffFileContents",
                  detail: "This host cannot expand unchanged pull request lines.",
                }),
              );
        }),
      );

    const diffFiles = makeDiffFiles(input, () => readDiff);
    let readDiff: (diffInput: PullRequestDiffInput) => {
      readonly key: string;
      readonly read: Effect.Effect<
        { readonly value: PullRequestDiffResult; readonly observedAt: number },
        PullRequestError
      >;
    };
    let armDiffSweep = () => {};
    const staleDiff = makeStaleDiff(() => armDiffSweep());
    const diffCache = yield* Cache.makeWith(
      (key: string) => {
        const [reference, cursor, commit, , path] = JSON.parse(key) as [
          string,
          string | null,
          string | null,
          string | null,
          string | null,
        ];
        return diffUncached({
          ...input.refOfCacheKey(reference),
          ...(path === null ? {} : { path }),
          ...(cursor === null ? {} : { cursor }),
          ...(commit === null ? {} : { commit }),
        } as PullRequestDiffInput).pipe(
          observeRead,
          Effect.tap(({ value, observedAt }) => {
            if (path === null) {
              diffFiles.record(JSON.stringify([reference, cursor, commit]), value, observedAt);
            }
            return Effect.void;
          }),
        );
      },
      {
        capacity: DIFF_CACHE_CAPACITY,
        timeToLive: (exit, key) => {
          if (!Exit.isSuccess(exit)) return Duration.zero;
          const commit = (JSON.parse(key) as ReadonlyArray<unknown>)[2];
          const ttl = Duration.toMillis(commit === null ? DIFF_CACHE_TTL : COMMIT_DIFF_CACHE_TTL);
          return Duration.millis(
            Math.max(0, exit.value.observedAt + ttl - input.clock.currentTimeMillisUnsafe()),
          );
        },
      },
    );
    let diffSweepPending = false;
    const sweepDiffs: Effect.Effect<void> = Effect.sleep(DIFF_SWEEP_INTERVAL).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          diffSweepPending = false;
          return staleDiff.dropExpired;
        }),
      ),
      Effect.flatMap((stale) =>
        Effect.map(Cache.keys(diffCache), (keys) => stale + Array.from(keys).length),
      ),
      Effect.map((held) => {
        if (held > 0) armDiffSweep();
      }),
    );
    armDiffSweep = () => {
      if (diffSweepPending) return;
      diffSweepPending = true;
      input.runFork(Effect.forkIn(sweepDiffs, input.scope));
    };
    readDiff = (diffInput: PullRequestDiffInput) => {
      const key = JSON.stringify([
        input.refCacheKey(diffInput),
        diffInput.cursor ?? null,
        diffInput.commit ?? null,
        diffInput.commit === undefined
          ? (input.lastGoodSummaryPeek(input.refCacheKey(diffInput))?.updatedAt ?? null)
          : null,
        diffInput.path ?? null,
      ]);
      const evictDiffs = Cache.entries(diffCache).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(
            diffCacheEvictions(Array.from(entries, ([heldKey, read]) => [heldKey, read.value] as const)),
            (evicted) => Cache.invalidate(diffCache, evicted),
          ),
        ),
        Effect.uninterruptible,
      );
      const read = Cache.get(diffCache, key).pipe(
        Effect.ensuring(evictDiffs),
        Effect.ensuring(Effect.sync(armDiffSweep)),
      );
      return { key, read };
    };

    const diff = (diffInput: PullRequestDiffInput) => {
      const { key, read } = readDiff(diffInput);
      return staleDiff.serve(
        key,
        read.pipe(Effect.map((held) => held.value)),
        input.runFork,
      );
    };

    const changesFile = (contentsInput: PullRequestDiffFileContentsInput) => {
      const wanted = diffFiles.fileKey(contentsInput.oldPath, contentsInput.newPath);
      const walk = (cursor: string | undefined): Effect.Effect<boolean, PullRequestError> =>
        diffFiles
          .read({
            ...contentsInput,
            ...(cursor === undefined ? {} : { cursor }),
            ...(contentsInput.commit === undefined ? {} : { commit: contentsInput.commit }),
          })
          .pipe(
            Effect.flatMap((slice) =>
              slice.files.has(wanted)
                ? Effect.succeed(true)
                : slice.nextCursor === null
                  ? Effect.succeed(false)
                  : walk(slice.nextCursor),
            ),
          );
      return walk(undefined);
    };

    const diffFileContents = (contentsInput: PullRequestDiffFileContentsInput) =>
      changesFile(contentsInput).pipe(
        Effect.flatMap((changed) =>
          changed
            ? readDiffFileContents(contentsInput)
            : Effect.fail(
                new PullRequestOperationError({
                  operation: "diffFileContents",
                  detail: "This file is not part of the change request.",
                  reason: "not-found",
                }),
              ),
        ),
      );

    return {
      diff: input.credentialCached(diff),
      diffFileContents,
    };
  });

const makeDiffFiles = (
  input: {
    readonly requireProject: (ref: PullRequestRef) => Effect.Effect<SupportedProject, PullRequestError>;
    readonly toPullRequestError: (
      operation: string,
    ) => (error: PullRequestProviderError) => PullRequestError;
    readonly refCacheKey: (ref: CredentialRef) => string;
    readonly credentialCached: <I extends PullRequestRef, Args extends ReadonlyArray<unknown>, A, E>(
      read: (value: I, ...args: Args) => Effect.Effect<A, E>,
    ) => (value: I, ...args: Args) => Effect.Effect<A, E | PullRequestError>;
  },
  readDiffOf: () => (diffInput: PullRequestDiffInput) => {
    readonly read: Effect.Effect<
      { readonly value: PullRequestDiffResult; readonly observedAt: number },
      PullRequestError
    >;
  },
) => {
  const held = new Map<
    string,
    {
      readonly at: number;
      readonly files: ReadonlySet<string>;
      readonly nextCursor: string | null;
    }
  >();
  const ttlMs = Duration.toMillis(DIFF_CACHE_TTL);
  const fileKey = (oldPath: string, newPath: string) => JSON.stringify([oldPath, newPath]);
  const sliceKey = (diffInput: PullRequestDiffInput) =>
    JSON.stringify([input.refCacheKey(diffInput), diffInput.cursor ?? null, diffInput.commit ?? null]);
  const recordPaths = (key: string, slice: ProviderDiffFilePaths, at: number) => {
    const entry = {
      at,
      files: new Set(slice.files.map((file) => fileKey(file.oldPath, file.newPath))),
      nextCursor: slice.nextCursor,
    };
    held.delete(key);
    if (held.size >= DIFF_CACHE_CAPACITY) {
      const oldest = held.keys().next().value;
      if (oldest !== undefined) held.delete(oldest);
    }
    held.set(key, entry);
    return entry;
  };
  const record = (key: string, slice: PullRequestDiffResult, at: number) =>
    recordPaths(
      key,
      {
        files: parseDiffFilePaths(slice.patch).map((file) => ({
          oldPath: file.oldPath ?? file.newPath ?? "",
          newPath: file.newPath ?? file.oldPath ?? "",
        })),
        nextCursor: slice.nextCursor,
      },
      at,
    );
  const read = Effect.fn("PullRequestService.read")(function* (diffInput: PullRequestDiffInput) {
    const key = sliceKey(diffInput);
    const now = yield* Clock.currentTimeMillis;
    const cached = held.get(key);
    if (cached !== undefined && now - cached.at <= ttlMs) return cached;
    const project = yield* input.requireProject(diffInput);
    if (project.api.capabilities.diff && project.api.getDiffFilePaths) {
      const slice = yield* project.api
        .getDiffFilePaths({
          cwd: project.project.workspaceRoot,
          repository: project.repository,
          host: project.host,
          number: diffInput.number,
          ...(diffInput.cursor === undefined ? {} : { cursor: diffInput.cursor }),
          ...(diffInput.commit === undefined ? {} : { commit: diffInput.commit }),
        })
        .pipe(Effect.mapError(input.toPullRequestError("diffFileContents")));
      return recordPaths(key, slice, now);
    }
    const { value, observedAt } = yield* readDiffOf()(diffInput).read;
    return record(key, value, observedAt);
  });
  return { read: input.credentialCached(read), record, fileKey };
};
