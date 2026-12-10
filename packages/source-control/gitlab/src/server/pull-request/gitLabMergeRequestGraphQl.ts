import { trimOptionalString as trimmed } from "@exodus/source-control-core/server/pullRequestUtils";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { PullRequestCheck, PullRequestReaction } from "@exodus/contracts/workspace";
import { decodeJsonResult } from "@exodus/shared/schemaJson";

import {
  decodeGraphQlMergeRequestJson,
  OptionalString,
  RawAwardEmojiNodesSchema,
  textEditedAt,
  toPipelineStatus,
  toReactions,
  type DecodeFailure,
} from "./gitLabMergeRequestJson.ts";

export const PIPELINE_STAGES_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      headPipeline {
        path
        stages(first: 100) {
          nodes {
            name
            status
            detailedStatus { label detailsPath }
            jobs(first: 100) {
              nodes {
                name status allowFailure retried webPath detailedStatus { label }
                downstreamPipeline { status path }
              }
              pageInfo { hasNextPage }
            }
          }
          pageInfo { hasNextPage }
        }
      }
    }
  }
}`;

const RawStageJobSchema = Schema.Struct({
  name: OptionalString,
  status: OptionalString,
  allowFailure: Schema.optional(Schema.NullOr(Schema.Boolean)),
  retried: Schema.optional(Schema.NullOr(Schema.Boolean)),
  webPath: OptionalString,
  detailedStatus: Schema.optional(Schema.NullOr(Schema.Struct({ label: OptionalString }))),
  downstreamPipeline: Schema.optional(
    Schema.NullOr(Schema.Struct({ status: OptionalString, path: OptionalString })),
  ),
});

const RawStageSchema = Schema.Struct({
  name: OptionalString,
  status: OptionalString,
  detailedStatus: Schema.optional(
    Schema.NullOr(Schema.Struct({ label: OptionalString, detailsPath: OptionalString })),
  ),
  jobs: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.Array(Schema.NullOr(RawStageJobSchema)),
        pageInfo: Schema.optional(
          Schema.NullOr(
            Schema.Struct({ hasNextPage: Schema.optional(Schema.NullOr(Schema.Boolean)) }),
          ),
        ),
      }),
    ),
  ),
});

const RawPipelineStagesSchema = Schema.Struct({
  errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        project: Schema.NullOr(
          Schema.Struct({
            mergeRequest: Schema.NullOr(
              Schema.Struct({
                headPipeline: Schema.NullOr(
                  Schema.Struct({
                    path: OptionalString,
                    stages: Schema.optional(
                      Schema.NullOr(
                        Schema.Struct({
                          nodes: Schema.Array(Schema.NullOr(RawStageSchema)),
                          pageInfo: Schema.optional(
                            Schema.NullOr(
                              Schema.Struct({
                                hasNextPage: Schema.optional(Schema.NullOr(Schema.Boolean)),
                              }),
                            ),
                          ),
                        }),
                      ),
                    ),
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
  ),
});

const decodePipelineStages = decodeJsonResult(RawPipelineStagesSchema);

/**
 * The head pipeline as one check per job, named after its stage. A stage whose jobs GitLab did
 * not list whole stays one check with GitLab's stage status. Null where there are no stages to
 * show, or GitLab returned only some of them, so the caller keeps the single pipeline check.
 */
export function decodePipelineStageChecksJson(
  raw: string,
  origin: string,
): Result.Result<ReadonlyArray<PullRequestCheck> | null, DecodeFailure> {
  const decoded = decodePipelineStages(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const pipeline = decoded.success.data?.project?.mergeRequest?.headPipeline;
  // Any stage left out could be the failed one, so a partial list is no list.
  if (
    (decoded.success.errors?.length ?? 0) > 0 ||
    pipeline?.stages?.pageInfo?.hasNextPage === true ||
    pipeline?.stages?.nodes.some((stage) => stage === null || trimmed(stage.name) === null) === true
  ) {
    return Result.succeed(null);
  }
  const link = (path: string | null) => (path?.startsWith("/") ? `${origin}${path}` : null);
  const checks: Array<PullRequestCheck> = [];
  for (const stage of pipeline?.stages?.nodes ?? []) {
    const name = trimmed(stage?.name);
    if (stage === null || name === null) continue;
    const jobs = stage.jobs?.nodes ?? [];
    const listedWhole =
      jobs.length > 0 &&
      stage.jobs?.pageInfo?.hasNextPage !== true &&
      jobs.every((job) => job !== null && trimmed(job.name) !== null);
    if (!listedWhole) {
      checks.push({
        name,
        status: toPipelineStatus(stage.status),
        description: trimmed(stage.detailedStatus?.label),
        url: link(trimmed(stage.detailedStatus?.detailsPath) ?? trimmed(pipeline?.path)),
      });
      continue;
    }
    for (const job of jobs) {
      if (job === null || job.retried === true) continue;
      // A trigger job reads as its downstream pipeline, as `decodeTriggerJobChecksJson` explains.
      const downstream = job.downstreamPipeline;
      const status = toPipelineStatus(downstream ? downstream.status : job.status);
      checks.push({
        name: `${name} / ${trimmed(job.name)}`,
        // The same reading as `manual`: GitLab was told this failure does not fail the pipeline.
        status: status === "failure" && job.allowFailure === true ? "neutral" : status,
        description: downstream ? "Downstream pipeline" : trimmed(job.detailedStatus?.label),
        url: link(trimmed(downstream ? downstream.path : job.webPath)),
      });
    }
  }
  return Result.succeed(checks.length === 0 ? null : checks);
}

export const AWARD_EMOJI_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!, $cursor: String) {
  currentUser { username }
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      awardEmoji { nodes { name user { username } } }
      notes(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { id author { username bot } lastEditedAt lastEditedBy { username } resolved awardEmoji { nodes { name user { username } } } }
      }
    }
  }
}`;

const decodeAwardEmojiPage = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      currentUser: Schema.optional(Schema.NullOr(Schema.Struct({ username: OptionalString }))),
      project: Schema.NullOr(
        Schema.Struct({
          mergeRequest: Schema.NullOr(
            Schema.Struct({
              awardEmoji: RawAwardEmojiNodesSchema,
              notes: Schema.optional(
                Schema.NullOr(
                  Schema.Struct({
                    pageInfo: Schema.optional(
                      Schema.Struct({
                        hasNextPage: Schema.optional(Schema.Boolean),
                        endCursor: OptionalString,
                      }),
                    ),
                    nodes: Schema.Array(
                      Schema.NullOr(
                        Schema.Struct({
                          id: OptionalString,
                          lastEditedAt: OptionalString,
                          lastEditedBy: Schema.optional(
                            Schema.NullOr(Schema.Struct({ username: OptionalString })),
                          ),
                          resolved: Schema.optional(Schema.NullOr(Schema.Boolean)),
                          // REST note authors carry no bot flag; GraphQL's does.
                          author: Schema.optional(
                            Schema.NullOr(
                              Schema.Struct({
                                username: OptionalString,
                                bot: Schema.optional(Schema.NullOr(Schema.Boolean)),
                              }),
                            ),
                          ),
                          awardEmoji: RawAwardEmojiNodesSchema,
                        }),
                      ),
                    ),
                  }),
                ),
              ),
            }),
          ),
        }),
      ),
    }),
  }),
);

function noteIdOf(gid: string | null | undefined): string | null {
  const id = trimmed(gid)?.split("/").at(-1);
  return id !== undefined && /^\d+$/.test(id) ? id : null;
}

export interface GitLabAwardEmojiPage {
  readonly reactions: ReadonlyArray<PullRequestReaction>;
  readonly reactionsByNoteId: ReadonlyMap<string, ReadonlyArray<PullRequestReaction>>;
  readonly editedAtByNoteId: ReadonlyMap<string, string>;
  readonly botLogins: ReadonlySet<string>;
  readonly nextCursor: string | null;
}

export function decodeAwardEmojiJson(
  raw: string,
): Result.Result<GitLabAwardEmojiPage, DecodeFailure> {
  const decoded = decodeAwardEmojiPage(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const data = decoded.success.data;
  const viewer = trimmed(data.currentUser?.username);
  const mergeRequest = data.project?.mergeRequest;
  const reactionsByNoteId = new Map<string, ReadonlyArray<PullRequestReaction>>();
  const editedAtByNoteId = new Map<string, string>();
  const botLogins = new Set<string>();
  for (const node of mergeRequest?.notes?.nodes ?? []) {
    const author = trimmed(node?.author?.username);
    if (author !== null && node?.author?.bot === true) botLogins.add(author);
    const id = noteIdOf(node?.id);
    if (id === null) continue;
    const reactions = toReactions(node?.awardEmoji, viewer);
    if (reactions.length > 0) reactionsByNoteId.set(id, reactions);
    const editedAt = textEditedAt(node);
    if (editedAt !== null) editedAtByNoteId.set(id, editedAt);
  }
  const pageInfo = mergeRequest?.notes?.pageInfo;
  return Result.succeed({
    reactions: toReactions(mergeRequest?.awardEmoji, viewer),
    reactionsByNoteId,
    editedAtByNoteId,
    botLogins,
    nextCursor: pageInfo?.hasNextPage === true ? (trimmed(pageInfo.endCursor) ?? null) : null,
  });
}

export const REPOSITORY_BLOBS_GRAPHQL_QUERY = `query($fullPath: ID!, $ref: String!, $paths: [String!]!) {
  project(fullPath: $fullPath) {
    repository {
      blobs(ref: $ref, paths: $paths) {
        nodes { path oid }
      }
    }
  }
}`;

const decodeRepositoryBlobs = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      project: Schema.NullOr(
        Schema.Struct({
          repository: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                blobs: Schema.optional(
                  Schema.NullOr(
                    Schema.Struct({
                      nodes: Schema.optional(
                        Schema.NullOr(
                          Schema.Array(
                            Schema.NullOr(
                              Schema.Struct({ path: OptionalString, oid: OptionalString }),
                            ),
                          ),
                        ),
                      ),
                    }),
                  ),
                ),
              }),
            ),
          ),
        }),
      ),
    }),
  }),
);

/** Null means unknown, not deleted; preserve viewed marks. */
export function decodeRepositoryBlobsJson(
  raw: string,
): Result.Result<ReadonlyMap<string, string> | null, DecodeFailure> {
  const decoded = decodeRepositoryBlobs(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const nodes = decoded.success.data.project?.repository?.blobs?.nodes;
  if (nodes === undefined || nodes === null) return Result.succeed(null);
  const blobs = new Map<string, string>();
  for (const node of nodes) {
    // Preserve path whitespace so blob-map keys match the caller's exact filenames.
    const path = node?.path;
    const oid = trimmed(node?.oid);
    if (path === undefined || path === null || path.length === 0 || oid === null) continue;
    blobs.set(path, oid);
  }
  return Result.succeed(blobs);
}

export const SOURCE_BRANCH_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      state sourceBranch diffHeadSha
      sourceProject { fullPath }
      userPermissions { removeSourceBranch }
    }
  }
}`;

const decodeSourceBranch = decodeGraphQlMergeRequestJson(
  Schema.Struct({
    state: Schema.String,
    sourceBranch: Schema.String,
    diffHeadSha: OptionalString,
    sourceProject: Schema.optional(Schema.NullOr(Schema.Struct({ fullPath: Schema.String }))),
    userPermissions: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          removeSourceBranch: Schema.optional(Schema.NullOr(Schema.Boolean)),
        }),
      ),
    ),
  }),
);

export interface GitLabSourceBranch {
  readonly open: boolean;
  readonly branch: string;
  readonly headSha: string | null;
  /** Null when the source project is gone or hidden from the viewer, as a deleted fork is. */
  readonly sourceProject: string | null;
  /** GitLab's own answer: false once the branch is gone, protected, or out of the viewer's reach. */
  readonly canDelete: boolean;
}

export function decodeSourceBranchJson(
  raw: string,
): Result.Result<GitLabSourceBranch | null, DecodeFailure> {
  return Result.map(decodeSourceBranch(raw), (decoded) => {
    const mergeRequest = decoded.data.project?.mergeRequest;
    if (mergeRequest == null) return null;
    return {
      // `locked` is GitLab's transient state while a merge runs, so only these two are settled.
      open: mergeRequest.state !== "merged" && mergeRequest.state !== "closed",
      branch: mergeRequest.sourceBranch,
      headSha: trimmed(mergeRequest.diffHeadSha),
      sourceProject: mergeRequest.sourceProject?.fullPath ?? null,
      canDelete: mergeRequest.userPermissions?.removeSourceBranch === true,
    };
  });
}

export const MERGE_MESSAGES_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) { title squashOnMerge defaultMergeCommitMessage defaultSquashCommitMessage }
  }
}`;

const decodeMergeMessages = decodeJsonResult(
  Schema.Struct({
    // A field that errored reads as null, which must not pass for an absent template.
    errors: Schema.optionalKey(Schema.Never),
    data: Schema.Struct({
      project: Schema.NullOr(
        Schema.Struct({
          mergeRequest: Schema.NullOr(
            Schema.Struct({
              title: OptionalString,
              squashOnMerge: Schema.optional(Schema.NullOr(Schema.Boolean)),
              defaultMergeCommitMessage: OptionalString,
              defaultSquashCommitMessage: OptionalString,
            }),
          ),
        }),
      ),
    }),
  }),
);

export interface GitLabMergeMessages {
  readonly title: string | null;
  readonly merge: string | null;
  readonly squash: string | null;
  /** GitLab squashes when the project always does or the merge request asks to. */
  readonly squashOnMerge: boolean;
}

/** The messages GitLab would write from the project's merge and squash templates. */
export function decodeMergeMessagesJson(
  raw: string,
): Result.Result<GitLabMergeMessages, DecodeFailure> {
  return Result.map(decodeMergeMessages(raw), (decoded) => {
    const mergeRequest = decoded.data.project?.mergeRequest;
    return {
      title: mergeRequest?.title ?? null,
      merge: mergeRequest?.defaultMergeCommitMessage ?? null,
      squash: mergeRequest?.defaultSquashCommitMessage ?? null,
      squashOnMerge: mergeRequest?.squashOnMerge === true,
    };
  });
}

const decodeMutationPayloads = decodeJsonResult(
  Schema.Struct({
    data: Schema.Record(
      Schema.String,
      Schema.NullOr(
        Schema.Struct({ errors: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))) }),
      ),
    ),
  }),
);

/** GitLab answers a refused mutation with HTTP 200 and the reasons in each payload's `errors`. */
export function decodeMutationErrorsJson(
  raw: string,
): Result.Result<ReadonlyArray<string>, DecodeFailure> {
  return Result.map(decodeMutationPayloads(raw), (decoded) =>
    Object.values(decoded.data).flatMap((payload) => payload?.errors ?? []),
  );
}
