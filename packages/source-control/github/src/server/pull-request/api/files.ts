import { isCommitSha } from "@exodus/source-control-core/server/pullRequestUtils";
import {
  diffFileSection,
  truncateLongDiffLines,
} from "@exodus/source-control-core/server/diffFileRevisions";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as RequestResolver from "effect/RequestResolver";
import * as GitHubGraphQlClient from "../../api/gitHubGraphQlClient.ts";
import { SetFileViewed, decodeMergeBase, decodeRevisionRefs } from "../gitHubPullRequestSchemas.ts";
import { PullRequestFilesViewed, PullRequestFileStats } from "../gitHubPullRequestReviewQueries.ts";
import {
  decodeCommitFilesJson,
  toPullRequestFilesViewedPage,
  toPullRequestFileStatsPage,
  decodePullRequestFilesJson,
} from "../gitHubPullRequestJson.ts";
import {
  GitHubDiffCursorError,
  GitHubDiffCommitError,
  GitHubDiffRevisionsUnavailableError,
  GitHubDiffFileContentsUnavailableError,
  type GitHubPullRequestApiError,
  type GitHubPullRequestDiffSlice,
  type PullRequestService,
} from "./contracts.ts";
import {
  parseRepositorySelector,
  readError,
  graphql,
  readCursorPages,
  decodeWith,
  type Transport,
} from "./transport.ts";

/** A large pull request can produce a multi-megabyte patch; past this it is truncated. */
const DIFF_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
// Withheld files are mostly minified bundles; megabyte lines would freeze the client's layout.
const WITHHELD_FILE_MAX_LINE_LENGTH = 1_000;
const DIFF_TIMEOUT = Duration.seconds(60);
const DIFF_FILE_MAX_OUTPUT_BYTES = 1024 * 1024;

// Larger pages make GitHub drop patches and report those files as 0/0.
const DIFF_FILES_PAGE_SIZE = 30;
const FILES_VIEWED_MAX_PAGES = 5;
const FILES_VIEWED_PER_REQUEST = 100;

function diffCursorPage(cursor: string): number | null {
  return /^[1-9][0-9]{0,6}$/.test(cursor) ? Number(cursor) : null;
}

function makeDiffPage({ api }: Transport) {
  const diffFilesPage = (input: {
    readonly cwd: string;
    readonly repository: string;
    readonly host: string;
    readonly number: number;
    readonly page: number;
    readonly commit?: string | undefined;
  }): Effect.Effect<GitHubPullRequestDiffSlice, GitHubPullRequestApiError> => {
    const { owner, name } = parseRepositorySelector(input.repository);
    const paging = `per_page=${DIFF_FILES_PAGE_SIZE}&page=${input.page}`;
    return api
      .rest({
        host: input.host,
        operation: "getPullRequestDiff",
        path:
          input.commit === undefined
            ? `repos/${owner}/${name}/pulls/${input.number}/files?${paging}`
            : `repos/${owner}/${name}/commits/${input.commit}?${paging}`,
        maxResponseBytes: DIFF_MAX_OUTPUT_BYTES,
        timeout: DIFF_TIMEOUT,
      })
      .pipe(
        Effect.flatMap((response) => {
          // Byte-truncated responses are unparseable JSON prefixes.
          if (response.truncated) {
            return Effect.fail(
              readError(
                input.cwd,
                "getPullRequestDiff",
                new Error(`Page ${input.page} of the changed files was too large to read.`),
              ),
            );
          }
          return decodeWith(
            input.cwd,
            "getPullRequestDiff",
            input.commit === undefined ? decodePullRequestFilesJson : decodeCommitFilesJson,
            response.body,
          );
        }),
        Effect.map((files) => {
          // Use raw row counts so malformed files cannot prematurely end pagination.
          const morePages = files.rawCount >= DIFF_FILES_PAGE_SIZE;
          return {
            patch: files.patch,
            truncated: files.truncated,
            nextCursor: morePages ? String(input.page + 1) : null,
            ...(files.omittedFileStats.length === 0
              ? {}
              : { omittedFileStats: files.omittedFileStats }),
          };
        }),
      );
  };

  return diffFilesPage;
}

export function makeFileContents({ api }: Transport) {
  const getPullRequestDiffFileContents: PullRequestService["getPullRequestDiffFileContents"] =
    Effect.fn("GitHubPullRequestApi.getPullRequestDiffFileContents")(function* (input) {
      if (input.commit !== undefined && !isCommitSha(input.commit)) {
        return yield* new GitHubDiffCommitError({ cwd: input.cwd });
      }
      const { owner, name } = parseRepositorySelector(input.repository);
      const refsResponse = yield* api.rest({
        host: input.host,
        operation: "getPullRequestDiffFileContents",
        path:
          input.commit === undefined
            ? `repos/${owner}/${name}/pulls/${input.number}`
            : `repos/${owner}/${name}/commits/${input.commit}`,
        timeout: DIFF_TIMEOUT,
      });
      const refs = decodeRevisionRefs(refsResponse.body);
      const baseRef = Option.isSome(refs)
        ? input.commit === undefined
          ? refs.value.base?.sha
          : (refs.value.parents?.[0]?.sha ?? "")
        : undefined;
      const headRef = Option.isSome(refs)
        ? input.commit === undefined
          ? refs.value.head?.sha
          : refs.value.sha
        : undefined;
      const rootCommitNewFile =
        input.commit !== undefined && input.changeType === "new" && baseRef === "";
      if (
        headRef === undefined ||
        (!rootCommitNewFile && (baseRef === undefined || !isCommitSha(baseRef))) ||
        !isCommitSha(headRef)
      ) {
        return yield* new GitHubDiffRevisionsUnavailableError({
          cwd: input.cwd,
          number: input.number,
          ...(input.commit === undefined ? {} : { commit: input.commit }),
        });
      }
      // A pull request's patch runs from the merge base, and the base branch may have moved on
      // since, so its old side is read there. Page 2 of a compare leaves out the file list; a
      // failed read falls back to the base branch tip.
      const oldRef =
        input.commit === undefined && input.changeType !== "new"
          ? yield* api
              .rest({
                host: input.host,
                operation: "getPullRequestDiffFileContents",
                path: `repos/${owner}/${name}/compare/${baseRef}...${headRef}?per_page=1&page=2`,
                timeout: DIFF_TIMEOUT,
              })
              .pipe(
                Effect.map((response) =>
                  decodeMergeBase(response.body).pipe(
                    Option.map((compare) => compare.merge_base_commit.sha),
                    Option.filter(isCommitSha),
                    Option.getOrElse(() => baseRef ?? ""),
                  ),
                ),
                Effect.orElseSucceed(() => baseRef ?? ""),
              )
          : (baseRef ?? "");

      const readFile = (revision: string, filePath: string) =>
        api
          .rest({
            host: input.host,
            operation: "getPullRequestDiffFileContents",
            accept: "application/vnd.github.raw+json",
            path: `repos/${owner}/${name}/contents/${filePath
              .split("/")
              .map(encodeURIComponent)
              .join("/")}?ref=${encodeURIComponent(revision)}`,
            maxResponseBytes: DIFF_FILE_MAX_OUTPUT_BYTES,
            timeout: DIFF_TIMEOUT,
          })
          .pipe(
            Effect.flatMap((response) =>
              response.truncated || response.body.includes("\0") || response.invalidUtf8
                ? Effect.fail(
                    new GitHubDiffFileContentsUnavailableError({
                      cwd: input.cwd,
                      path: filePath,
                      reason: response.truncated ? "oversized" : "binary",
                    }),
                  )
                : Effect.succeed(response.body),
            ),
          );

      const [oldContents, newContents] = yield* Effect.all(
        [
          input.changeType === "new" ? Effect.succeed("") : readFile(oldRef, input.oldPath),
          input.changeType === "deleted" ? Effect.succeed("") : readFile(headRef, input.newPath),
        ],
        { concurrency: 2 },
      );
      return { oldContents, newContents };
    });

  return {
    getPullRequestDiffFileContents,
  } satisfies Partial<PullRequestService>;
}

export function makeDiff(transport: Transport) {
  const { api } = transport;
  const diffFilesPage = makeDiffPage(transport);
  return {
    getPullRequestDiff: Effect.fn("GitHubPullRequestApi.getPullRequestDiff")(function (input) {
      const filesPage = (page: number) =>
        diffFilesPage({
          cwd: input.cwd,
          repository: input.repository,
          host: input.host,
          number: input.number,
          page,
          ...(input.commit === undefined ? {} : { commit: input.commit }),
        });
      if (input.commit !== undefined && !isCommitSha(input.commit)) {
        return Effect.fail(new GitHubDiffCommitError({ cwd: input.cwd }));
      }
      const { owner, name } = parseRepositorySelector(input.repository);
      const fullDiff = (maxResponseBytes: number) =>
        api.rest({
          host: input.host,
          operation: "getPullRequestDiff",
          path:
            input.commit === undefined
              ? `repos/${owner}/${name}/pulls/${input.number}`
              : `repos/${owner}/${name}/commits/${input.commit}`,
          accept: "application/vnd.github.diff",
          maxResponseBytes,
          timeout: DIFF_TIMEOUT,
        });
      // GitHub has no per-file diff, so a withheld file is cut from the whole patch here and
      // only its section reaches the client.
      if (input.path !== undefined) {
        const path = input.path;
        return fullDiff(WITHHELD_FILE_DIFF_MAX_OUTPUT_BYTES).pipe(
          Effect.flatMap((response) => {
            const section = response.truncated ? null : diffFileSection(response.body, path);
            if (section === null) {
              return Effect.fail(
                readError(
                  input.cwd,
                  "getPullRequestDiff",
                  new Error(
                    response.truncated
                      ? `The diff for ${path} is too large to load.`
                      : `GitHub's diff does not include ${path}.`,
                  ),
                ),
              );
            }
            return Effect.succeed({
              patch: truncateLongDiffLines(section, WITHHELD_FILE_MAX_LINE_LENGTH),
              truncated: false,
              nextCursor: null,
            });
          }),
        );
      }
      if (input.cursor !== undefined) {
        const page = diffCursorPage(input.cursor);
        return page === null
          ? Effect.fail(new GitHubDiffCursorError({ cwd: input.cwd }))
          : filesPage(page);
      }
      // A withheld file is read from the whole diff, so it is readable unless GitHub refused that.
      const readableFirstPage = () =>
        filesPage(1).pipe(
          Effect.map((slice): GitHubPullRequestDiffSlice => ({
            ...slice,
            withheldFilesReadable: true,
          })),
        );
      if (input.commit !== undefined) {
        return readableFirstPage();
      }
      return fullDiff(DIFF_MAX_OUTPUT_BYTES).pipe(
        Effect.flatMap((response) =>
          response.truncated
            ? readableFirstPage()
            : Effect.succeed({ patch: response.body, truncated: false, nextCursor: null }),
        ),
        // Above 300 changed files (or about 20,000 lines), GitHub returns 406; use the paged
        // files API. That refusal also covers a single file's read, so none is offered.
        Effect.catchTags({
          GitHubApiResponseError: (error) => filesPage(1).pipe(Effect.mapError(() => error)),
        }),
      );
    }),
  } satisfies Partial<PullRequestService>;
}

export function makeFileState({ client, pullRequestNodeId }: Transport) {
  // GitHub has no bulk viewed-file mutation; aliases combine individual paths into one request.
  const setFileViewedResolver = client
    .aliased(SetFileViewed)
    .pipe(RequestResolver.batchN(FILES_VIEWED_PER_REQUEST));

  return {
    getPullRequestFilesViewed: Effect.fn("GitHubPullRequestApi.getPullRequestFilesViewed")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const target = { ...input, operation: "getPullRequestFilesViewed" };
        return readCursorPages(
          (after) =>
            client
              .execute(PullRequestFilesViewed, {
                owner,
                name,
                number: input.number,
                ...(after === null ? {} : { after }),
              })
              .pipe(Effect.map(toPullRequestFilesViewedPage)),
          {
            maxPages: FILES_VIEWED_MAX_PAGES,
            hasNextPage: (page) => page.nextCursor !== null,
            endCursor: (page) => page.nextCursor,
          },
        ).pipe(
          graphql(target),
          Effect.map(({ pages, truncated }) => ({
            files: pages.flatMap((page) => page.files),
            truncated,
          })),
        );
      },
    ),

    getPullRequestFileStats: Effect.fn("GitHubPullRequestApi.getPullRequestFileStats")(
      function (input) {
        const { owner, name } = parseRepositorySelector(input.repository);
        const target = { ...input, operation: "getPullRequestFileStats" };
        return readCursorPages(
          (after) =>
            client
              .execute(PullRequestFileStats, {
                owner,
                name,
                number: input.number,
                ...(after === null ? {} : { after }),
              })
              .pipe(Effect.map(toPullRequestFileStatsPage)),
          {
            maxPages: FILES_VIEWED_MAX_PAGES,
            hasNextPage: (page) => page.nextCursor !== null,
            endCursor: (page) => page.nextCursor,
          },
        ).pipe(
          graphql(target),
          Effect.map(({ pages, truncated }) => ({
            files: pages.flatMap((page) => page.files),
            truncated,
          })),
        );
      },
    ),

    setPullRequestFilesViewed: Effect.fn("GitHubPullRequestApi.setPullRequestFilesViewed")(
      function (input) {
        if (input.files.length === 0) return Effect.void;
        const target = { ...input, operation: "setPullRequestFilesViewed" };
        return pullRequestNodeId(target).pipe(
          Effect.flatMap((pullRequestId) =>
            // Top-level mutation fields run in order, so the last toggle for a path wins.
            Effect.forEach(
              input.files,
              (file) =>
                GitHubGraphQlClient.request(
                  { pullRequestId, path: file.path, viewed: file.viewed },
                  setFileViewedResolver,
                ),
              { concurrency: "unbounded", discard: true },
            ),
          ),
          graphql(target),
        );
      },
    ),
  } satisfies Partial<PullRequestService>;
}
