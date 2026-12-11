import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import type {
  PullRequestAction,
  PullRequestCheck,
  PullRequestComment,
  PullRequestInvolvement,
  PullRequestLabel,
  PullRequestListState,
  PullRequestMergeMethod,
} from "@exodus/contracts/workspace";

import { sortChecks } from "@exodus/source-control-core/server/pullRequestChecks";

import * as AzureDevOpsCli from "../cli/AzureDevOpsCli.ts";
import { blobContent, readBlobZip } from "./azureDevOpsBlobZip.ts";
import {
  actionArgs,
  type AzureDevOpsPullRequestCliError,
  AzureDevOpsPullRequestIncompleteError,
  AzureDevOpsPullRequestReadError,
  AzureDevOpsReviewerNameError,
  AzureDevOpsViewerUnavailableError,
  involvementArgs,
  isReviewerName,
  statusArgs,
} from "./azureDevOpsPullRequestErrors.ts";
import {
  decodeItemContentJson,
  decodeIterationChangesJson,
  decodeIterationsJson,
  decodeLabelsJson,
  decodePolicyChecksJson,
  decodePullRequestJson,
  decodePullRequestListJson,
  decodeThreadsJson,
  decodeViewerJson,
  type AzureDevOpsChangeEntry,
  type AzureDevOpsItemContent,
  type AzureDevOpsIteration,
  type AzureDevOpsPullRequest,
  type AzureDevOpsRepositoryLocation,
} from "./azureDevOpsPullRequestJson.ts";
import type { ProviderListCursor } from "@exodus/source-control-core/server/PullRequestProvider";

export {
  type AzureDevOpsPullRequestCliError,
  AzureDevOpsPullRequestIncompleteError,
  AzureDevOpsPullRequestReadError,
  AzureDevOpsReviewerNameError,
  AzureDevOpsViewerUnavailableError,
};

const REST_API_VERSION = "7.1";
const PULL_REQUEST_LIST_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
/** A 2,000-file page exceeds the default 1 MiB output budget. */
const CHANGE_ENTRIES_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** JSON escaping and base64 can exceed the decoded file's size. */
const ITEM_CONTENT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** A larger batch is left to per-file reads rather than held in memory at once. */
const BLOB_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024;
/** Matches what a per-file read could carry. */
const BLOB_MAX_BYTES = ITEM_CONTENT_MAX_OUTPUT_BYTES;
/** Blobs past this, together, are left to per-file reads, which hold a few at a time. */
const BLOB_BATCH_MAX_BYTES = 16 * 1024 * 1024;
const BLOB_ID = /^[0-9a-f]{40}$/i;
/** Review history is unpaged and independent of diff size. */
const REVIEW_HISTORY_MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

const POLICY_EVALUATIONS_PER_PAGE = 100;
const MAX_POLICY_EVALUATIONS = 1000;

/** Azure's iteration-change page limit. */
const CHANGE_ENTRIES_PER_PAGE = 2000;

/** Count raw entries, including folders and malformed rows. */
const MAX_CHANGE_ENTRIES = 10_000;

export interface AzureDevOpsIterationChanges {
  readonly changes: ReadonlyArray<AzureDevOpsChangeEntry>;
  readonly truncated: boolean;
}

export class AzureDevOpsPullRequestCli extends Context.Service<
  AzureDevOpsPullRequestCli,
  {
    readonly getViewer: (input: {
      readonly cwd: string;
    }) => Effect.Effect<string, AzureDevOpsPullRequestCliError>;

    readonly listPullRequests: (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly state: PullRequestListState;
      readonly involvement: PullRequestInvolvement;
      readonly viewer: string;
      readonly limit: number;
      /** Matched by `--creator`, which takes the email a row shows as its login. */
      readonly author?: string | undefined;
      /**
       * Where to carry on from. Azure has no date filter for a pull request listing, so the only
       * part of a cursor it can use is how many rows have already been handed over.
       */
      readonly cursor?: ProviderListCursor | undefined;
    }) => Effect.Effect<
      {
        readonly items: ReadonlyArray<AzureDevOpsPullRequest>;
        readonly truncated: boolean;
        readonly cursorAdvance: number;
      },
      AzureDevOpsPullRequestCliError
    >;

    readonly getPullRequest: (input: {
      readonly cwd: string;
      readonly number: number;
    }) => Effect.Effect<AzureDevOpsPullRequest, AzureDevOpsPullRequestCliError>;

    readonly listPolicyChecks: (input: {
      readonly cwd: string;
      readonly number: number;
      /** Azure holds builds back on a draft, which reads the same as a build about to start. */
      readonly isDraft: boolean;
    }) => Effect.Effect<ReadonlyArray<PullRequestCheck>, AzureDevOpsPullRequestCliError>;

    readonly listThreads: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly number: number;
    }) => Effect.Effect<ReadonlyArray<PullRequestComment>, AzureDevOpsPullRequestCliError>;

    /** `az repos pr show` returns null labels, so the detail reads them here. */
    readonly listLabels: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly number: number;
    }) => Effect.Effect<ReadonlyArray<PullRequestLabel>, AzureDevOpsPullRequestCliError>;

    readonly listIterations: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly number: number;
    }) => Effect.Effect<ReadonlyArray<AzureDevOpsIteration>, AzureDevOpsPullRequestCliError>;

    /** Changes cover the whole PR from its merge base. */
    readonly listIterationChanges: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly number: number;
      readonly iterationId: number;
    }) => Effect.Effect<AzureDevOpsIterationChanges, AzureDevOpsPullRequestCliError>;

    readonly readItemContent: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly path: string;
      readonly commit: string;
    }) => Effect.Effect<AzureDevOpsItemContent, AzureDevOpsPullRequestCliError>;

    /**
     * Many files in one `az` run, by blob id, keyed by lowercase id. A blob only Azure's item read
     * decodes faithfully, or one too large to carry, is left out.
     */
    readonly readBlobs: (input: {
      readonly cwd: string;
      readonly location: AzureDevOpsRepositoryLocation;
      readonly objectIds: ReadonlyArray<string>;
    }) => Effect.Effect<
      ReadonlyMap<string, AzureDevOpsItemContent>,
      AzureDevOpsPullRequestCliError
    >;

    readonly runPullRequestAction: (input: {
      readonly cwd: string;
      readonly number: number;
      readonly action: PullRequestAction;
      readonly mergeMethod?: PullRequestMergeMethod;
    }) => Effect.Effect<AzureDevOpsPullRequest | void, AzureDevOpsPullRequestCliError>;

    readonly updatePullRequest: (input: {
      readonly cwd: string;
      readonly number: number;
      readonly title?: string | undefined;
      readonly body?: string | undefined;
    }) => Effect.Effect<void, AzureDevOpsPullRequestCliError>;

    readonly setPullRequestReviewers: (input: {
      readonly cwd: string;
      readonly number: number;
      readonly reviewers: ReadonlyArray<string>;
      readonly requested: boolean;
    }) => Effect.Effect<void, AzureDevOpsPullRequestCliError>;
  }
>()("@exodus/source-control-azure-devops/server/pull-request/AzureDevOpsPullRequestCli") {}

/** @public */
export const make = Effect.gen(function* () {
  const azure = yield* AzureDevOpsCli.AzureDevOpsCli;
  const fileSystem = yield* FileSystem.FileSystem;

  const detectArgs = ["--detect", "true"] as const;

  const executeJson = (input: {
    readonly cwd: string;
    readonly args: ReadonlyArray<string>;
    readonly maxOutputBytes?: number;
  }) =>
    azure.execute({
      cwd: input.cwd,
      args: [...input.args, "--only-show-errors", "--output", "json"],
      ...(input.maxOutputBytes === undefined ? {} : { maxOutputBytes: input.maxOutputBytes }),
    });

  /** Use the extension's credentials; `az rest` uses the default tenant. */
  const invoke = <A>(input: {
    readonly cwd: string;
    readonly operation: string;
    readonly resource: string;
    readonly routeParameters: ReadonlyArray<string>;
    readonly queryParameters?: ReadonlyArray<string>;
    readonly maxOutputBytes?: number;
    readonly decode: (raw: string) => Result.Result<A, unknown>;
  }): Effect.Effect<A, AzureDevOpsPullRequestCliError> =>
    readJson({
      cwd: input.cwd,
      operation: input.operation,
      ...(input.maxOutputBytes === undefined ? {} : { maxOutputBytes: input.maxOutputBytes }),
      args: [
        "devops",
        "invoke",
        ...detectArgs,
        "--area",
        "git",
        "--resource",
        input.resource,
        "--api-version",
        REST_API_VERSION,
        "--route-parameters",
        ...input.routeParameters,
        ...(input.queryParameters === undefined
          ? []
          : ["--query-parameters", ...input.queryParameters]),
      ],
      decode: input.decode,
    });

  const readJson = <A>(input: {
    readonly cwd: string;
    readonly operation: string;
    readonly args: ReadonlyArray<string>;
    readonly maxOutputBytes?: number;
    readonly decode: (raw: string) => Result.Result<A, unknown>;
  }): Effect.Effect<A, AzureDevOpsPullRequestCliError> =>
    executeJson(input).pipe(
      Effect.flatMap((result) => {
        const decoded = input.decode(result.stdout.trim());
        return Result.isSuccess(decoded)
          ? Effect.succeed(decoded.success)
          : Effect.fail(
              new AzureDevOpsPullRequestReadError({
                command: "az",
                cwd: input.cwd,
                operation: input.operation,
                cause: decoded.failure,
              }),
            );
      }),
    );

  /** Azure's items route requires a leading slash. */
  const toItemPath = (path: string) => (path.startsWith("/") ? path : `/${path}`);

  const repositoryRoute = (location: AzureDevOpsRepositoryLocation): ReadonlyArray<string> => [
    `project=${location.project}`,
    `repositoryId=${location.repository}`,
  ];

  const pullRequestRoute = (input: {
    readonly location: AzureDevOpsRepositoryLocation;
    readonly number: number;
  }): ReadonlyArray<string> => [
    ...repositoryRoute(input.location),
    `pullRequestId=${input.number}`,
  ];

  /** Decoding can shorten a non-final page; advance by raw rows. */
  const paginatePullRequests = Effect.fn("AzureDevOpsPullRequestCli.listPullRequests")(
    function* (input: {
      readonly cwd: string;
      readonly repository: string;
      readonly state: PullRequestListState;
      readonly involvement: PullRequestInvolvement;
      readonly viewer: string;
      readonly author?: string | undefined;
      readonly limit: number;
      readonly cursor?: ProviderListCursor | undefined;
    }) {
      const initialSkip = input.cursor?.delivered ?? 0;
      let collectedCount = 0;
      let cursorAdvance = 0;
      let hitLimit = false;
      const paged = yield* forgeHttp.paginateCursor({
        initialCursor: String(initialSkip),
        maxPages: 50,
        detectCycles: false,
        fetchPage: (cursor) => {
          const skip = Number(cursor ?? initialSkip);
          const remaining = input.limit - collectedCount;
          const top = remaining + 1;
          return readJson({
            cwd: input.cwd,
            operation: "listPullRequests",
            maxOutputBytes: PULL_REQUEST_LIST_MAX_OUTPUT_BYTES,
            args: [
              "repos",
              "pr",
              "list",
              ...detectArgs,
              "--repository",
              input.repository,
              ...statusArgs(input.state),
              ...involvementArgs(input),
              ...(input.author === undefined || input.involvement === "authored"
                ? []
                : ["--creator", input.author]),
              "--include-links",
              ...(skip === 0 ? [] : ["--skip", String(skip)]),
              "--top",
              String(top),
            ],
            decode: (raw) =>
              raw.length === 0 ? Result.succeed(null) : decodePullRequestListJson(raw),
          }).pipe(Effect.map((batch) => ({ batch, skip, remaining, top })));
        },
        extract: ({ batch, skip, remaining, top }) => {
          if (batch === null) return { items: [], nextCursor: null };
          const lastItemIndex = batch.rawIndexes[remaining - 1];
          if (lastItemIndex !== undefined) {
            const consumed = lastItemIndex + 1;
            cursorAdvance += consumed;
            collectedCount += remaining;
            hitLimit = consumed < batch.rawCount || batch.rawCount === top;
            return { items: batch.items.slice(0, remaining), nextCursor: null };
          }
          cursorAdvance += batch.rawCount;
          collectedCount += batch.items.length;
          if (batch.rawCount < top) return { items: batch.items, nextCursor: null };
          return { items: batch.items, nextCursor: String(skip + batch.rawCount) };
        },
      });
      return { items: paged.items, truncated: hitLimit || paged.truncated, cursorAdvance };
    },
  );

  return AzureDevOpsPullRequestCli.of({
    getViewer: Effect.fn("AzureDevOpsPullRequestCli.getViewer")(function (input) {
      return executeJson({ cwd: input.cwd, args: ["account", "show", "--query", "user"] }).pipe(
        Effect.flatMap((result): Effect.Effect<string, AzureDevOpsPullRequestCliError> => {
          const decoded = decodeViewerJson(`{"user":${result.stdout.trim() || "null"}}`);
          if (!Result.isSuccess(decoded)) {
            return Effect.fail(
              new AzureDevOpsPullRequestReadError({
                command: "az",
                cwd: input.cwd,
                operation: "getViewer",
                cause: decoded.failure,
              }),
            );
          }
          return decoded.success === null
            ? Effect.fail(new AzureDevOpsViewerUnavailableError({ command: "az", cwd: input.cwd }))
            : Effect.succeed(decoded.success);
        }),
        // `az account show` cannot identify PAT logins; the extension resolves `--creator me`.
        Effect.catchIf(
          (error) => error._tag !== "AzureDevOpsCliUnavailableError",
          () =>
            executeJson({
              cwd: input.cwd,
              args: [
                "repos",
                "pr",
                "list",
                ...detectArgs,
                "--creator",
                "me",
                "--status",
                "all",
                "--top",
                "1",
              ],
            }).pipe(
              Effect.flatMap((result): Effect.Effect<string, AzureDevOpsPullRequestCliError> => {
                const decoded = decodePullRequestListJson(result.stdout.trim() || "[]");
                const login = Result.isSuccess(decoded)
                  ? decoded.success.items[0]?.author?.login
                  : undefined;
                return login === undefined
                  ? Effect.fail(
                      new AzureDevOpsViewerUnavailableError({ command: "az", cwd: input.cwd }),
                    )
                  : Effect.succeed(login);
              }),
            ),
        ),
      );
    }),

    listPullRequests: paginatePullRequests,

    getPullRequest: Effect.fn("AzureDevOpsPullRequestCli.getPullRequest")(function (input) {
      return readJson({
        cwd: input.cwd,
        operation: "getPullRequest",
        args: ["repos", "pr", "show", ...detectArgs, "--id", String(input.number)],
        decode: decodePullRequestJson,
      }).pipe(
        Effect.filterOrFail(
          (pr) => pr !== null,
          () =>
            new AzureDevOpsPullRequestIncompleteError({
              command: "az",
              cwd: input.cwd,
              number: input.number,
            }),
        ),
      );
    }),

    listPolicyChecks: Effect.fn("AzureDevOpsPullRequestCli.listPolicyChecks")(function* (input) {
      const unreadable = (cause: unknown) =>
        new AzureDevOpsPullRequestReadError({
          command: "az",
          cwd: input.cwd,
          operation: "listPolicyChecks",
          cause,
        });
      const paged = yield* forgeHttp.paginatePageNumber({
        initialPage: 0,
        maxPages: Math.floor(MAX_POLICY_EVALUATIONS / POLICY_EVALUATIONS_PER_PAGE),
        fetchPage: (pageIndex) =>
          executeJson({
            cwd: input.cwd,
            args: [
              "repos",
              "pr",
              "policy",
              "list",
              ...detectArgs,
              "--id",
              String(input.number),
              "--top",
              String(POLICY_EVALUATIONS_PER_PAGE),
              "--skip",
              String(pageIndex * POLICY_EVALUATIONS_PER_PAGE),
            ],
          }).pipe(
            Effect.flatMap((result) => {
              if (result.stdoutTruncated)
                return Effect.fail(unreadable("Policy output was truncated"));
              const page = decodePolicyChecksJson(result.stdout.trim(), { isDraft: input.isDraft });
              return Result.isSuccess(page)
                ? Effect.succeed(page.success)
                : Effect.fail(unreadable(page.failure));
            }),
          ),
        extract: (page, pageIndex) => ({
          items: page.checks,
          nextPage: page.rawCount < POLICY_EVALUATIONS_PER_PAGE ? null : pageIndex + 1,
        }),
      });
      if (paged.truncated) return yield* unreadable("Policy evaluations exceeded the read limit");
      return sortChecks(paged.items);
    }),

    listThreads: Effect.fn("AzureDevOpsPullRequestCli.listThreads")(function (input) {
      return invoke({
        cwd: input.cwd,
        operation: "listThreads",
        resource: "pullRequestThreads",
        routeParameters: pullRequestRoute(input),
        maxOutputBytes: REVIEW_HISTORY_MAX_OUTPUT_BYTES,
        decode: decodeThreadsJson,
      });
    }),

    listLabels: Effect.fn("AzureDevOpsPullRequestCli.listLabels")(function (input) {
      return invoke({
        cwd: input.cwd,
        operation: "listLabels",
        resource: "pullRequestLabels",
        routeParameters: pullRequestRoute(input),
        decode: decodeLabelsJson,
      });
    }),

    listIterations: Effect.fn("AzureDevOpsPullRequestCli.listIterations")(function (input) {
      return invoke({
        cwd: input.cwd,
        operation: "listIterations",
        resource: "pullRequestIterations",
        routeParameters: pullRequestRoute(input),
        maxOutputBytes: REVIEW_HISTORY_MAX_OUTPUT_BYTES,
        decode: decodeIterationsJson,
      });
    }),

    listIterationChanges: Effect.fn("AzureDevOpsPullRequestCli.listIterationChanges")(
      function* (input) {
        let hitLimit = false;
        const paged = yield* forgeHttp.paginateCursor({
          initialCursor: "0",
          maxPages: 50,
          detectCycles: false,
          fetchPage: (cursor) => {
            const skip = Number(cursor ?? "0");
            return invoke({
              cwd: input.cwd,
              operation: "listIterationChanges",
              resource: "pullRequestIterationChanges",
              routeParameters: [...pullRequestRoute(input), `iterationId=${input.iterationId}`],
              queryParameters: [`$top=${CHANGE_ENTRIES_PER_PAGE}`, `$skip=${skip}`],
              maxOutputBytes: CHANGE_ENTRIES_MAX_OUTPUT_BYTES,
              decode: decodeIterationChangesJson,
            }).pipe(Effect.map((answer) => ({ answer, skip })));
          },
          extract: ({ answer, skip }) => {
            if (answer.nextSkip === null) return { items: answer.changes, nextCursor: null };
            if (answer.nextSkip <= skip || answer.nextSkip >= MAX_CHANGE_ENTRIES) {
              hitLimit = true;
              return { items: answer.changes, nextCursor: null };
            }
            return { items: answer.changes, nextCursor: String(answer.nextSkip) };
          },
        });
        return { changes: paged.items, truncated: hitLimit || paged.truncated };
      },
    ),

    readBlobs: Effect.fn("AzureDevOpsPullRequestCli.readBlobs")(function* (input) {
      const requested = new Map<string, string>();
      // Azure states ids in uppercase and names entries in lowercase.
      for (const id of input.objectIds) {
        const key = id.toLowerCase();
        if (BLOB_ID.test(id) && !requested.has(key)) requested.set(key, id);
      }
      if (requested.size === 0) return new Map<string, AzureDevOpsItemContent>();
      const readFailure = (cause: unknown) =>
        new AzureDevOpsPullRequestReadError({
          command: "az",
          cwd: input.cwd,
          operation: "readBlobs",
          cause,
        });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const directory = yield* fileSystem
            .makeTempDirectoryScoped({ prefix: "t3-azure-blobs-" })
            .pipe(Effect.mapError(readFailure));
          const request = `${directory}/ids.json`;
          // invoke refuses to overwrite its output, so the archive gets a name nothing holds yet.
          const archive = `${directory}/blobs.zip`;
          yield* fileSystem
            .writeFileString(
              request,
              `[${[...requested.values()].map((id) => `"${id}"`).join(",")}]`,
            )
            .pipe(Effect.mapError(readFailure));
          yield* azure.execute({
            cwd: input.cwd,
            args: [
              "devops",
              "invoke",
              ...detectArgs,
              "--area",
              "git",
              "--resource",
              "blobs",
              "--api-version",
              REST_API_VERSION,
              "--route-parameters",
              ...repositoryRoute(input.location),
              "--http-method",
              "POST",
              "--in-file",
              request,
              "--accept-media-type",
              "application/zip",
              "--out-file",
              archive,
              "--only-show-errors",
            ],
          });
          const size = yield* fileSystem.stat(archive).pipe(
            Effect.map((info) => Number(info.size)),
            Effect.mapError(readFailure),
          );
          const contents = new Map<string, AzureDevOpsItemContent>();
          if (size > BLOB_ARCHIVE_MAX_BYTES) return contents;
          const zip = yield* fileSystem.readFile(archive).pipe(Effect.mapError(readFailure));
          const entries = readBlobZip(zip, BLOB_MAX_BYTES, BLOB_BATCH_MAX_BYTES);
          if (entries === null) return yield* readFailure("Azure returned an unreadable archive.");
          for (const [id, bytes] of entries) {
            const content = requested.has(id) ? blobContent(bytes) : null;
            if (content !== null) contents.set(id, content);
          }
          return contents;
        }),
      );
    }),

    readItemContent: Effect.fn("AzureDevOpsPullRequestCli.readItemContent")(function (input) {
      return invoke({
        cwd: input.cwd,
        operation: "readItemContent",
        resource: "items",
        routeParameters: repositoryRoute(input.location),
        queryParameters: [
          // `az devops invoke` does not escape query values, so `#` or `&` in a path would truncate it.
          `path=${encodeURIComponent(toItemPath(input.path))}`,
          "versionDescriptor.versionType=commit",
          `versionDescriptor.version=${input.commit}`,
          "includeContent=true",
          // Encoded content cannot identify binaries; request Azure's binary flag.
          "includeContentMetadata=true",
          // `az devops invoke` requires JSON; otherwise Azure returns raw file bytes.
          "$format=json",
        ],
        maxOutputBytes: ITEM_CONTENT_MAX_OUTPUT_BYTES,
        decode: decodeItemContentJson,
      });
    }),

    setPullRequestReviewers: Effect.fn("AzureDevOpsPullRequestCli.setPullRequestReviewers")(
      function* (input) {
        if (input.reviewers.some((reviewer) => !isReviewerName(reviewer))) {
          return yield* new AzureDevOpsReviewerNameError({ command: "az", cwd: input.cwd });
        }
        return yield* azure
          .execute({
            cwd: input.cwd,
            args: [
              "repos",
              "pr",
              "reviewer",
              input.requested ? "add" : "remove",
              ...detectArgs,
              "--id",
              String(input.number),
              // Repeating `--reviewers` replaces the earlier list.
              "--reviewers",
              ...input.reviewers,
              "--only-show-errors",
              "--output",
              "json",
            ],
          })
          .pipe(Effect.asVoid);
      },
    ),

    runPullRequestAction: Effect.fn("AzureDevOpsPullRequestCli.runPullRequestAction")(
      function (input) {
        return azure
          .execute({
            cwd: input.cwd,
            args: [
              "repos",
              "pr",
              "update",
              ...detectArgs,
              "--id",
              String(input.number),
              ...actionArgs(input.action, input.mergeMethod),
              "--only-show-errors",
              "--output",
              "json",
            ],
          })
          .pipe(
            // `pr update` prints the pull request it left, in the shape `pr show` prints.
            Effect.map((result) => {
              const decoded = decodePullRequestJson(result.stdout.trim());
              return Result.isSuccess(decoded) ? (decoded.success ?? undefined) : undefined;
            }),
          );
      },
    ),

    updatePullRequest: Effect.fn("AzureDevOpsPullRequestCli.updatePullRequest")(function (input) {
      // One argv entry preserves leading dashes and multi-string descriptions.
      const fields = [
        ...(input.title === undefined ? [] : [AzureDevOpsCli.textOption("--title", input.title)]),
        ...(input.body === undefined
          ? []
          : [AzureDevOpsCli.textOption("--description", input.body)]),
      ];
      // az has one stdin, so each value read from it needs its own call.
      const batches =
        fields.filter((field) => field.stdin !== undefined).length > 1
          ? fields.map((field) => [field])
          : [fields];
      return Effect.forEach(
        batches,
        (batch) => {
          const stdin = batch.find((field) => field.stdin !== undefined)?.stdin;
          return azure.execute({
            cwd: input.cwd,
            args: [
              "repos",
              "pr",
              "update",
              ...detectArgs,
              "--id",
              String(input.number),
              ...batch.map((field) => field.arg),
              "--only-show-errors",
              "--output",
              "json",
            ],
            ...(stdin === undefined ? {} : { stdin }),
          });
        },
        { discard: true },
      );
    }),
  });
});

export const layer = Layer.effect(AzureDevOpsPullRequestCli, make);
