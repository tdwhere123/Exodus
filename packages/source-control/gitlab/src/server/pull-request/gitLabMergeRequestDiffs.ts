import { isCommitSha } from "@exodus/source-control-core/server/pullRequestUtils";
import {
  diffFileSection,
  truncateLongDiffLines,
} from "@exodus/source-control-core/server/diffFileRevisions";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import type * as GitLabCli from "../cli/GitLabCli.ts";
import type { GlabTransport } from "../cli/gitLabTransport.ts";
import {
  decodeCommitDiffRefsJson,
  decodeCommitsJson,
  decodeMergeRequestChangesJson,
  decodeMergeRequestDiffsJson,
} from "./gitLabMergeRequestConversationJson.ts";
import {
  COMMIT_PAGE_SIZE,
  DIFF_FILE_MAX_OUTPUT_BYTES,
  DIFF_MAX_OUTPUT_BYTES,
  DIFF_TIMEOUT_MS,
  diffPageSize,
  GitLabDiffCommitError,
  GitLabDiffCommitParentUnavailableError,
  GitLabDiffCursorError,
  GitLabDiffFileContentsUnavailableError,
  GitLabDiffRefsUnavailableError,
  isVcsProcessExitError,
  orWhenUnanswered,
  readError,
  WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES,
  WITHHELD_FILE_MAX_LINE_LENGTH,
  type GitLabMergeRequestDiffSlice,
  type GitLabPullRequestCliError,
} from "./gitLabMergeRequestErrors.ts";
import { diffCursorPage, projectPath, query } from "./gitLabMergeRequestFilters.ts";
import {
  decodeRepositoryBlobsJson,
  REPOSITORY_BLOBS_GRAPHQL_QUERY,
} from "./gitLabMergeRequestGraphQl.ts";
import { decodeDiffRefsJson, type GitLabDiffRefs } from "./gitLabMergeRequestJson.ts";
import {
  decodeMergeRequestFileStatsJson,
  MERGE_REQUEST_FILE_STATS_GRAPHQL_QUERY,
} from "./gitLabMergeRequestListGraphQl.ts";

// GitLab charges by path count and returns one connection page; respect both limits.
const BLOB_PATHS_PER_REQUEST = 100;

const diffPage = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly page: number;
    readonly commit?: string | undefined;
  },
): Effect.Effect<
  GitLabMergeRequestDiffSlice & {
    readonly withheldPaths: ReadonlyArray<string>;
    readonly legacy: boolean;
  },
  GitLabPullRequestCliError
> =>
  transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/${
        input.commit === undefined
          ? `merge_requests/${input.number}/diffs`
          : `repository/commits/${input.commit}/diff`
      }?${query([
        ["per_page", String(diffPageSize(input.commit))],
        ["page", String(input.page)],
      ])}`,
      maxOutputBytes: DIFF_MAX_OUTPUT_BYTES,
      timeoutMs: DIFF_TIMEOUT_MS,
      operation: "getMergeRequestDiff",
      decode: (raw) =>
        Result.map(decodeMergeRequestDiffsJson(raw), (decoded) => ({ decoded, legacy: false })),
    })
    .pipe(
      Effect.catchTags({
        GitLabCliCommandError: (error) => {
          if (
            input.commit !== undefined ||
            input.page !== 1 ||
            !isVcsProcessExitError(error.cause) ||
            error.cause.failureKind !== "not-found"
          ) {
            return Effect.fail(error);
          }
          // GitLab before 15.7 has no /diffs endpoint. /changes returns one complete slice.
          return transport.readDecoded({
            cwd: input.cwd,
            host: input.host,
            path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/changes?access_raw_diffs=true`,
            maxOutputBytes: DIFF_MAX_OUTPUT_BYTES,
            timeoutMs: DIFF_TIMEOUT_MS,
            operation: "getMergeRequestDiff",
            decode: (raw) =>
              Result.map(decodeMergeRequestChangesJson(raw), (decoded) => ({
                decoded,
                legacy: true,
              })),
          });
        },
      }),
      Effect.map(({ decoded, legacy }) => {
        const patch = decoded.patch;
        // Counted before decoding, so a page whose files all failed to decode still moves on
        // rather than pointing the reader back at the page it just read.
        const morePages = !legacy && decoded.rawCount >= diffPageSize(input.commit);
        return {
          // Terminate slices so a hunkless header cannot run into the next slice.
          patch: patch.length === 0 ? patch : patch.replace(/\n?$/, "\n"),
          truncated: decoded.truncated,
          nextCursor: morePages ? String(input.page + 1) : null,
          withheldPaths: decoded.withheldPaths,
          legacy,
        };
      }),
    );

/** Reads diff pages only until every header is found, for the files ranged comments sit on. */
export const patchCovering = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
  headers: ReadonlyArray<string>,
): Effect.Effect<string, GitLabPullRequestCliError> => {
  if (headers.length === 0) return Effect.succeed("");
  return forgeHttp
    .paginatePageNumber({
      maxPages: 100,
      fetchPage: (page) => diffPage(transport, { ...input, page }),
      extract: (slice, page) => ({
        items: [slice.patch],
        nextPage: slice.nextCursor === null ? null : page + 1,
      }),
      until: (patches) => {
        const combined = `\n${patches.join("")}`;
        return headers.every((header) => combined.includes(`\n${header}`));
      },
    })
    .pipe(Effect.map((result) => result.items.join("")));
};

const mergeRequestFileStats = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
) =>
  transport.graphql({
    cwd: input.cwd,
    host: input.host,
    operation: "getMergeRequestFileStats",
    query: MERGE_REQUEST_FILE_STATS_GRAPHQL_QUERY,
    variables: { fullPath: input.repository, iid: String(input.number) },
    decode: decodeMergeRequestFileStatsJson,
    allowTruncated: true,
  });

// GitLab has no per-file diff, so a withheld file is cut from the whole raw diff here and
// only its section reaches the client. `/raw_diffs` needs GitLab 17.9 or newer.
const withheldFileDiff = (
  gitlab: GitLabCli.GitLabCli["Service"],
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly commit?: string | undefined;
    readonly path: string;
  },
): Effect.Effect<GitLabMergeRequestDiffSlice, GitLabPullRequestCliError> => {
  if (input.commit !== undefined) {
    return Effect.fail(
      readError(
        input.cwd,
        "getMergeRequestDiff",
        new Error("A commit's withheld files cannot be read one at a time."),
      ),
    );
  }
  return gitlab
    .execute({
      cwd: input.cwd,
      host: input.host,
      args: [
        "api",
        `projects/${projectPath(input.repository)}/merge_requests/${input.number}/raw_diffs`,
      ],
      maxOutputBytes: WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES,
      timeoutMs: DIFF_TIMEOUT_MS,
    })
    .pipe(
      Effect.flatMap((result) => {
        const section = result.stdoutTruncated ? null : diffFileSection(result.stdout, input.path);
        return section === null
          ? Effect.fail(
              readError(
                input.cwd,
                "getMergeRequestDiff",
                new Error(
                  result.stdoutTruncated
                    ? `The diff for ${input.path} is too large to load.`
                    : `GitLab's diff does not include ${input.path}.`,
                ),
              ),
            )
          : Effect.succeed({
              patch: truncateLongDiffLines(section, WITHHELD_FILE_MAX_LINE_LENGTH),
              truncated: false,
              nextCursor: null,
            });
      }),
    );
};

export function getDiffRefs(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
): Effect.Effect<GitLabDiffRefs, GitLabPullRequestCliError> {
  return transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}`,
      operation: "getDiffRefs",
      allowTruncated: true,
      decode: (raw) => decodeDiffRefsJson(raw),
    })
    .pipe(
      Effect.filterOrFail(
        (refs): refs is GitLabDiffRefs => refs !== null,
        () =>
          new GitLabDiffRefsUnavailableError({
            command: "glab",
            cwd: input.cwd,
            number: input.number,
          }),
      ),
    );
}

export const getMergeRequestFileStatsHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.getMergeRequestFileStats")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) => mergeRequestFileStats(transport, input),
  );

export const listCommitsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listCommits")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly number: number;
    }) =>
      transport.readDecoded({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/commits?${query(
          [
            ["per_page", String(COMMIT_PAGE_SIZE)],
            ["with_stats", "true"],
          ],
        )}`,
        operation: "listCommits",
        allowTruncated: true,
        decode: (raw) => decodeCommitsJson(raw),
      }),
  );

const getCommitDiffRefs = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly commit: string;
    readonly allowRoot: boolean;
  },
): Effect.Effect<GitLabDiffRefs, GitLabPullRequestCliError> =>
  transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/repository/commits/${input.commit}`,
      operation: "getMergeRequestDiffFileContents",
      allowTruncated: true,
      decode: (raw) => decodeCommitDiffRefsJson(raw),
    })
    .pipe(
      Effect.flatMap((refs) =>
        refs === null
          ? input.allowRoot
            ? Effect.succeed({ baseSha: "", headSha: input.commit, startSha: "" })
            : Effect.fail(
                new GitLabDiffCommitParentUnavailableError({
                  command: "glab",
                  cwd: input.cwd,
                  commit: input.commit,
                }),
              )
          : Effect.succeed(refs),
      ),
    );

const blobsAt = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly ref: string;
    readonly paths: ReadonlyArray<string>;
  },
): Effect.Effect<ReadonlyMap<string, string> | null, GitLabPullRequestCliError> =>
  transport.graphql({
    cwd: input.cwd,
    host: input.host,
    operation: "getFileRevisions",
    query: REPOSITORY_BLOBS_GRAPHQL_QUERY,
    variables: { fullPath: input.repository, ref: input.ref, paths: input.paths },
    decode: decodeRepositoryBlobsJson,
    allowTruncated: true,
  });

export const fileRevisions = (
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly paths: ReadonlyArray<string>;
  },
): Effect.Effect<ReadonlyMap<string, string>, GitLabPullRequestCliError> =>
  input.paths.length === 0
    ? Effect.succeed(new Map())
    : getDiffRefs(transport, input).pipe(
        Effect.flatMap((refs) => {
          const batches: Array<ReadonlyArray<string>> = [];
          for (let at = 0; at < input.paths.length; at += BLOB_PATHS_PER_REQUEST) {
            batches.push(input.paths.slice(at, at + BLOB_PATHS_PER_REQUEST));
          }
          return Effect.forEach(
            batches,
            (paths) =>
              blobsAt(transport, { ...input, ref: refs.headSha, paths }).pipe(
                Effect.map((page) => ({ paths, page })),
              ),
            { concurrency: 2 },
          ).pipe(
            Effect.map((pages) => {
              const revisions = new Map<string, string>();
              for (const { paths, page } of pages) {
                // Unanswered paths are unknown; omit them to preserve viewed marks.
                if (page === null) continue;
                for (const [path, oid] of page) revisions.set(path, oid);
                for (const path of paths) {
                  if (!revisions.has(path)) revisions.set(path, "");
                }
              }
              return revisions as ReadonlyMap<string, string>;
            }),
          );
        }),
      );

export const getMergeRequestDiffHandler = (deps: {
  readonly gitlab: GitLabCli.GitLabCli["Service"];
  readonly transport: GlabTransport<GitLabPullRequestCliError>;
}) =>
  Effect.fn("GitLabPullRequestCli.getMergeRequestDiff")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly cursor?: string | undefined;
    readonly commit?: string | undefined;
    readonly path?: string | undefined;
  }): Effect.fn.Return<GitLabMergeRequestDiffSlice, GitLabPullRequestCliError> {
    if (input.commit !== undefined && !isCommitSha(input.commit)) {
      return yield* new GitLabDiffCommitError({ command: "glab", cwd: input.cwd });
    }
    const target = {
      cwd: input.cwd,
      host: input.host,
      repository: input.repository,
      number: input.number,
      ...(input.commit === undefined ? {} : { commit: input.commit }),
    };
    if (input.path !== undefined) {
      return yield* withheldFileDiff(deps.gitlab, { ...target, path: input.path });
    }
    const page = input.cursor === undefined ? 1 : diffCursorPage(input.cursor);
    if (page === null) {
      return yield* new GitLabDiffCursorError({ command: "glab", cwd: input.cwd });
    }
    const { withheldPaths, legacy, ...slice } = yield* diffPage(deps.transport, {
      ...target,
      page,
    });
    // A commit's diff has no per-file counts or raw diff to read a withheld file from.
    if (input.commit !== undefined) return slice;
    const readable = page === 1 && !legacy ? { withheldFilesReadable: true } : {};
    if (withheldPaths.length === 0) return { ...slice, ...readable };
    const stats = yield* orWhenUnanswered(mergeRequestFileStats(deps.transport, target), {
      files: [],
      truncated: true,
    });
    const statsByPath = new Map(stats.files.map((file) => [file.path, file]));
    const omittedFileStats = withheldPaths.flatMap((path) => {
      const stat = statsByPath.get(path);
      return stat === undefined
        ? []
        : [{ path, additions: stat.additions, deletions: stat.deletions }];
    });
    return {
      ...slice,
      ...readable,
      ...(omittedFileStats.length === 0 ? {} : { omittedFileStats }),
    };
  });

export const getMergeRequestDiffFileContentsHandler = (deps: {
  readonly gitlab: GitLabCli.GitLabCli["Service"];
  readonly transport: GlabTransport<GitLabPullRequestCliError>;
}) =>
  Effect.fn("GitLabPullRequestCli.getMergeRequestDiffFileContents")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly commit?: string | undefined;
    readonly changeType: "change" | "rename-pure" | "rename-changed" | "new" | "deleted";
    readonly oldPath: string;
    readonly newPath: string;
  }) {
    if (input.commit !== undefined && !isCommitSha(input.commit)) {
      return yield* new GitLabDiffCommitError({ command: "glab", cwd: input.cwd });
    }
    const refs = yield* input.commit === undefined
      ? getDiffRefs(deps.transport, input)
      : getCommitDiffRefs(deps.transport, {
          cwd: input.cwd,
          host: input.host,
          repository: input.repository,
          commit: input.commit,
          allowRoot: input.changeType === "new",
        });

    const readFile = (revision: string, filePath: string) =>
      deps.gitlab
        .execute({
          cwd: input.cwd,
          host: input.host,
          args: [
            "api",
            `projects/${projectPath(input.repository)}/repository/files/${encodeURIComponent(
              filePath,
            )}/raw?ref=${encodeURIComponent(revision)}`,
          ],
          maxOutputBytes: DIFF_FILE_MAX_OUTPUT_BYTES,
          timeoutMs: DIFF_TIMEOUT_MS,
        })
        .pipe(
          Effect.flatMap((result) =>
            result.stdoutTruncated ||
            result.stdout.includes("\0") ||
            result.stdoutInvalidUtf8 === true
              ? Effect.fail(
                  new GitLabDiffFileContentsUnavailableError({
                    command: "glab",
                    cwd: input.cwd,
                    path: filePath,
                    reason: result.stdoutTruncated ? "oversized" : "binary",
                  }),
                )
              : Effect.succeed(result.stdout),
          ),
        );

    const [oldContents, newContents] = yield* Effect.all(
      [
        input.changeType === "new" ? Effect.succeed("") : readFile(refs.baseSha, input.oldPath),
        input.changeType === "deleted" ? Effect.succeed("") : readFile(refs.headSha, input.newPath),
      ],
      { concurrency: 2 },
    );
    return { oldContents, newContents };
  });
