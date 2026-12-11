import { trimOptionalString as trimmed } from "@exodus/source-control-core/server/pullRequestUtils";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type {
  PullRequestChecksState,
  PullRequestLabel,
  PullRequestReviewDecision,
} from "@exodus/contracts/workspace";
import type { ProviderChangeRequestWatchFingerprint } from "@exodus/source-control-core/server/PullRequestProvider";
import { decodeJsonResult } from "@exodus/shared/schemaJson";

import {
  decodeGraphQlMergeRequestJson,
  OptionalString,
  RawGraphQlLabelNodeSchema,
  textEditedAt,
  toActor,
  toLabels,
  toMergeability,
  toPipelineStatus,
  toState,
  type DecodeFailure,
  type GitLabMergeRequestListItem,
} from "./gitLabMergeRequestJson.ts";

/** What a listed merge request needs beyond REST: its approval, reviewer and pipeline state. */
const LIST_STATE_GRAPHQL_FIELDS = `iid approved approvedBy(first: 1) { nodes { username } }
  reviewers(first: 20) { nodes { username mergeRequestInteraction { reviewState } } }
  headPipeline { status }`;

export const LIST_STATES_GRAPHQL_QUERY = `query($fullPath: ID!, $iids: [String!]) {
  metadata { enterprise }
  project(fullPath: $fullPath) {
    mergeRequests(iids: $iids, first: 100) {
      nodes { ${LIST_STATE_GRAPHQL_FIELDS} }
    }
  }
}`;

const RawMetadataSchema = Schema.optional(
  Schema.NullOr(Schema.Struct({ enterprise: Schema.optional(Schema.NullOr(Schema.Boolean)) })),
);

const RawListStateFields = {
  iid: Schema.String,
  approved: Schema.optional(Schema.NullOr(Schema.Boolean)),
  approvedBy: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
      }),
    ),
  ),
  reviewers: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.NullOr(
                Schema.Struct({
                  username: OptionalString,
                  mergeRequestInteraction: Schema.optional(
                    Schema.NullOr(Schema.Struct({ reviewState: OptionalString })),
                  ),
                }),
              ),
            ),
          ),
        ),
      }),
    ),
  ),
  headPipeline: Schema.optional(Schema.NullOr(Schema.Struct({ status: OptionalString }))),
};

const RawListStateNodeSchema = Schema.Struct(RawListStateFields);

const decodeListStates = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      metadata: RawMetadataSchema,
      project: Schema.NullOr(
        Schema.Struct({
          mergeRequests: Schema.optional(
            Schema.NullOr(
              Schema.Struct({ nodes: Schema.Array(Schema.NullOr(RawListStateNodeSchema)) }),
            ),
          ),
        }),
      ),
    }),
  }),
);

export interface GitLabMergeRequestListState {
  /** Absent when the approval state can't be judged. */
  readonly reviewDecision?: PullRequestReviewDecision | null;
  readonly checksState: PullRequestChecksState | null;
}

function toChecksState(pipelineStatus: string | null | undefined): PullRequestChecksState | null {
  if (pipelineStatus == null) return null;
  switch (toPipelineStatus(pipelineStatus)) {
    case "success":
      return "passing";
    case "failure":
    case "cancelled":
      return "failing";
    case "pending":
      return "pending";
    default:
      return null;
  }
}

/**
 * Only Enterprise Edition holds `approved` to the project's approval rules, so an unapproved
 * merge request there still needs review even when someone, such as a bot, approved it.
 * Community Edition reports `approved` once anyone approves and requires no review.
 * A reviewer asking for changes outranks both, as it does on GitHub.
 */
function toListState(
  node: typeof RawListStateNodeSchema.Type,
  enterprise: boolean | null | undefined,
): GitLabMergeRequestListState {
  const checksState = toChecksState(node.headPipeline?.status);
  if (
    node.reviewers?.nodes?.some(
      (reviewer) => reviewer?.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES",
    )
  ) {
    return { reviewDecision: "changes-requested", checksState };
  }
  const approvals = node.approvedBy?.nodes?.length;
  if (
    node.approved == null ||
    approvals === undefined ||
    (node.approved === false && approvals === 0 && enterprise == null)
  ) {
    return { checksState };
  }
  return {
    reviewDecision:
      node.approved === false && (enterprise || approvals > 0)
        ? "review-required"
        : approvals > 0
          ? "approved"
          : null,
    checksState,
  };
}

export function decodeListStatesJson(
  raw: string,
): Result.Result<ReadonlyMap<number, GitLabMergeRequestListState>, DecodeFailure> {
  const decoded = decodeListStates(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const enterprise = decoded.success.data.metadata?.enterprise;
  const states = new Map<number, GitLabMergeRequestListState>();
  for (const node of decoded.success.data.project?.mergeRequests?.nodes ?? []) {
    const number = Number(node?.iid);
    if (node === null || !Number.isSafeInteger(number)) continue;
    states.set(number, toListState(node, enterprise));
  }
  return Result.succeed(states);
}

/** The fields a listed merge request needs, so one GraphQL read stands in for REST and states. */
export const LIST_ITEM_GRAPHQL_FIELDS = `${LIST_STATE_GRAPHQL_FIELDS}
  title webUrl state draft createdAt updatedAt mergedAt sourceBranch targetBranch
  conflicts mergeStatusEnum author { username name avatarUrl } labels(first: 100) { nodes { title color description } }`;

const RawGraphqlListNodeSchema = Schema.Struct({
  ...RawListStateFields,
  title: Schema.String,
  webUrl: Schema.String,
  state: OptionalString,
  draft: Schema.optional(Schema.NullOr(Schema.Boolean)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  mergedAt: OptionalString,
  sourceBranch: Schema.String,
  targetBranch: Schema.String,
  conflicts: Schema.optional(Schema.NullOr(Schema.Boolean)),
  mergeStatusEnum: OptionalString,
  author: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        username: OptionalString,
        name: OptionalString,
        avatarUrl: OptionalString,
      }),
    ),
  ),
  labels: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        nodes: Schema.optional(
          Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlLabelNodeSchema))),
        ),
      }),
    ),
  ),
});

// GitLab answers `project: null` for a project the reader cannot see, which REST reports as an error.
const decodeGraphqlList = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      metadata: RawMetadataSchema,
      project: Schema.Struct({
        mergeRequests: Schema.Struct({
          pageInfo: Schema.Struct({
            hasNextPage: Schema.Boolean,
            endCursor: OptionalString,
          }),
          nodes: Schema.Array(Schema.Unknown),
        }),
      }),
    }),
  }),
);

export interface GitLabMergeRequestGraphqlPage {
  readonly items: ReadonlyArray<GitLabMergeRequestListItem>;
  readonly states: ReadonlyMap<number, GitLabMergeRequestListState>;
  /** Count before decoding, so a page of rows that fail to decode still moves on. */
  readonly rawCount: number;
  readonly hasNextPage: boolean;
  readonly endCursor: string | null;
}

export function decodeMergeRequestGraphqlListJson(
  raw: string,
): Result.Result<GitLabMergeRequestGraphqlPage, DecodeFailure> {
  const decoded = decodeGraphqlList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const page = decoded.success.data.project.mergeRequests;
  const enterprise = decoded.success.data.metadata?.enterprise;
  const items: GitLabMergeRequestListItem[] = [];
  const states = new Map<number, GitLabMergeRequestListState>();
  for (const node of forgeHttp.collectValidItems(RawGraphqlListNodeSchema, page.nodes)) {
    const number = Number(node.iid);
    if (!Number.isSafeInteger(number)) continue;
    const avatarUrl = trimmed(node.author?.avatarUrl);
    items.push({
      number,
      title: node.title,
      url: node.webUrl,
      author: toActor(
        node.author == null
          ? null
          : {
              username: node.author.username ?? "",
              name: node.author.name,
              // GraphQL gives an uploaded avatar as a path on the instance; REST gives a full URL.
              avatar_url:
                avatarUrl == null ? null : (URL.parse(avatarUrl, node.webUrl)?.toString() ?? null),
            },
      ),
      headBranch: node.sourceBranch,
      baseBranch: node.targetBranch,
      state: toState({ state: node.state, merged_at: node.mergedAt }),
      isDraft: node.draft ?? false,
      mergeability: toMergeability({
        has_conflicts: node.conflicts,
        merge_status: node.mergeStatusEnum,
      }),
      additions: 0,
      deletions: 0,
      createdAt: node.createdAt,
      updatedAt: node.updatedAt,
      reviewRequestLogins: (node.reviewers?.nodes ?? []).flatMap((reviewer) => {
        const login = trimmed(reviewer?.username);
        return login === null ? [] : [login];
      }),
      labels: toLabels(
        (node.labels?.nodes ?? []).flatMap((label) =>
          label ? [{ name: label.title, color: label.color, description: label.description }] : [],
        ),
      ),
    });
    states.set(number, toListState(node, enterprise));
  }
  return Result.succeed({
    items,
    states,
    rawCount: page.nodes.length,
    hasNextPage: page.pageInfo.hasNextPage,
    endCursor: trimmed(page.pageInfo.endCursor),
  });
}

export const SERVER_VERSION_GRAPHQL_QUERY = "{ metadata { version } }";

const decodeServerVersion = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      metadata: Schema.optional(Schema.NullOr(Schema.Struct({ version: OptionalString }))),
    }),
  }),
);

/**
 * Whether the GraphQL merge request list takes every filter the REST list does: `search` came
 * last, in 17.9. An instance that hides its version keeps REST.
 */
export function decodeGraphqlListSupportJson(raw: string): Result.Result<boolean, DecodeFailure> {
  return Result.map(decodeServerVersion(raw), (decoded) => {
    const match = /^(\d+)\.(\d+)/u.exec(decoded.data.metadata?.version?.trim() ?? "");
    if (match === null) return false;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 17 || (major === 17 && minor >= 9);
  });
}

/**
 * Line counts for merge requests of one project. The REST listing carries no line counts, and
 * reading each diff to count them would cost a request per row, so GraphQL's per-merge-request
 * summary is asked for in one read instead.
 */
export const MERGE_REQUEST_STATS_GRAPHQL_QUERY = `query($fullPath: ID!, $iids: [String!]) {
  project(fullPath: $fullPath) {
    mergeRequests(iids: $iids, first: 100) {
      nodes { iid diffStatsSummary { additions deletions } }
    }
  }
}`;

const LineCountsSchema = Schema.Struct({ additions: Schema.Int, deletions: Schema.Int });

const decodeMergeRequestStats = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      project: Schema.NullOr(
        Schema.Struct({
          mergeRequests: Schema.optional(
            Schema.NullOr(
              Schema.Struct({
                nodes: Schema.Array(
                  Schema.NullOr(
                    Schema.Struct({
                      iid: Schema.String,
                      diffStatsSummary: Schema.NullOr(LineCountsSchema),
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

/**
 * The counts by merge request number. A merge request GitLab returned no summary for is left
 * out rather than counted as zero, so its row keeps whatever it already showed.
 */
export function decodeMergeRequestStatsJson(
  raw: string,
): Result.Result<
  ReadonlyMap<number, { readonly additions: number; readonly deletions: number }>,
  DecodeFailure
> {
  return Result.map(decodeMergeRequestStats(raw), (decoded) => {
    const stats = new Map<number, { readonly additions: number; readonly deletions: number }>();
    for (const node of decoded.data.project?.mergeRequests?.nodes ?? []) {
      const iid = Number(node?.iid);
      if (!Number.isSafeInteger(iid) || iid <= 0 || node?.diffStatsSummary == null) continue;
      stats.set(iid, node.diffStatsSummary);
    }
    return stats;
  });
}

/**
 * GitLab lets whoever may change a merge request's metadata set its labels. The labels ride along
 * because GET /merge_requests/:iid ignores `with_labels_details` and so carries no colours.
 */
export const LABEL_PERMISSION_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      userPermissions { adminMergeRequest }
      labels(first: 100) { nodes { title color description } }
    }
  }
}`;

const decodeLabelPermission = decodeGraphQlMergeRequestJson(
  Schema.Struct({
    userPermissions: Schema.Struct({ adminMergeRequest: Schema.Boolean }),
    labels: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          nodes: Schema.optional(
            Schema.NullOr(Schema.Array(Schema.NullOr(RawGraphQlLabelNodeSchema))),
          ),
        }),
      ),
    ),
  }),
);

export interface GitLabLabelPermission {
  readonly viewerCanEditLabels: boolean;
  readonly labels: ReadonlyArray<PullRequestLabel> | null;
}

export function decodeLabelPermissionJson(
  raw: string,
): Result.Result<GitLabLabelPermission, DecodeFailure> {
  return Result.map(decodeLabelPermission(raw), (decoded) => {
    const mergeRequest = decoded.data.project?.mergeRequest;
    return {
      viewerCanEditLabels: mergeRequest?.userPermissions.adminMergeRequest === true,
      labels:
        mergeRequest?.labels == null
          ? null
          : toLabels(
              (mergeRequest.labels.nodes ?? []).flatMap((label) =>
                label
                  ? [{ name: label.title, color: label.color, description: label.description }]
                  : [],
              ),
            ),
    };
  });
}

/**
 * GitLab lets whoever can push to a fork's branch allow maintainer pushes, but once allowed the
 * target's maintainers can push too, so only the author may change it, as on GitHub. GitLab
 * drops the setting unless the source branch is unprotected and neither project is private
 * (`MergeRequest#collaborative_push_possible?`).
 */
export const MAINTAINER_EDITS_PERMISSION_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  currentUser { username }
  project(fullPath: $fullPath) {
    visibility
    mergeRequest(iid: $iid) {
      author { username }
      userPermissions { pushToSourceBranch }
      sourceBranchProtected
      sourceProject { visibility }
    }
  }
}`;

const decodeMaintainerEditsPermission = decodeJsonResult(
  Schema.Struct({
    data: Schema.Struct({
      currentUser: Schema.NullOr(Schema.Struct({ username: Schema.String })),
      project: Schema.NullOr(
        Schema.Struct({
          visibility: Schema.NullOr(Schema.String),
          mergeRequest: Schema.NullOr(
            Schema.Struct({
              author: Schema.NullOr(Schema.Struct({ username: Schema.String })),
              userPermissions: Schema.Struct({ pushToSourceBranch: Schema.Boolean }),
              sourceBranchProtected: Schema.Boolean,
              sourceProject: Schema.NullOr(
                Schema.Struct({ visibility: Schema.NullOr(Schema.String) }),
              ),
            }),
          ),
        }),
      ),
    }),
  }),
);

export function decodeMaintainerEditsPermissionJson(
  raw: string,
): Result.Result<boolean, DecodeFailure> {
  return Result.map(decodeMaintainerEditsPermission(raw), (decoded) => {
    const { currentUser, project } = decoded.data;
    const mergeRequest = project?.mergeRequest;
    const isPublicOrInternal = (visibility: string | null | undefined) =>
      visibility === "public" || visibility === "internal";
    return (
      currentUser !== null &&
      mergeRequest?.author?.username === currentUser.username &&
      mergeRequest.userPermissions.pushToSourceBranch &&
      !mergeRequest.sourceBranchProtected &&
      isPublicOrInternal(project?.visibility) &&
      isPublicOrInternal(mergeRequest.sourceProject?.visibility)
    );
  });
}

/** Per-file line counts for one merge request, which the code/tests/generated breakdown sorts. */
export const MERGE_REQUEST_FILE_STATS_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      diffStatsSummary { fileCount }
      diffStats { path additions deletions }
    }
  }
}`;

const decodeMergeRequestFileStats = decodeGraphQlMergeRequestJson(
  Schema.Struct({
    diffStatsSummary: Schema.NullOr(Schema.Struct({ fileCount: Schema.Int })),
    diffStats: Schema.NullOr(
      Schema.Array(Schema.Struct({ path: Schema.String, ...LineCountsSchema.fields })),
    ),
  }),
);

/**
 * GitLab stops listing files past its diff limits while the summary still counts them all, so a
 * shorter list is reported as truncated rather than as a breakdown that misses lines.
 */
export function decodeMergeRequestFileStatsJson(raw: string): Result.Result<
  {
    readonly files: ReadonlyArray<{
      readonly path: string;
      readonly additions: number;
      readonly deletions: number;
    }>;
    readonly truncated: boolean;
  },
  DecodeFailure
> {
  return Result.map(decodeMergeRequestFileStats(raw), (decoded) => {
    const mergeRequest = decoded.data.project?.mergeRequest;
    const files = mergeRequest?.diffStats ?? [];
    const fileCount = mergeRequest?.diffStatsSummary?.fileCount;
    return { files, truncated: fileCount === undefined || files.length < fileCount };
  });
}

/**
 * One cheap read that tells a watch whether anything it reports on changed. Edits to comments
 * older than the newest 100 are missed here and left to the watch's periodic full reread.
 * Finished job counts move whenever one job settles while its pipeline still runs, and bridge
 * jobs are read because their downstream pipelines are checks of their own.
 */
export const MERGE_REQUEST_WATCH_FINGERPRINT_GRAPHQL_QUERY = `query($fullPath: ID!, $iid: String!) {
  project(fullPath: $fullPath) {
    mergeRequest(iid: $iid) {
      state mergeStatusEnum detailedMergeStatus conflicts diffHeadSha
      userPermissions { updateMergeRequest }
      headPipeline {
        id status
        succeeded: jobs(retried: false, statuses: [SUCCESS]) { count }
        failed: jobs(retried: false, statuses: [FAILED]) { count }
        stopped: jobs(retried: false, statuses: [CANCELED, SKIPPED]) { count }
        jobs(jobKind: BRIDGE, retried: false, first: 100) {
          pageInfo { hasNextPage }
          nodes { name status downstreamPipeline { id status } }
        }
      }
      userNotesCount
      notes(filter: ONLY_COMMENTS, last: 100) {
        nodes { lastEditedAt lastEditedBy { username } resolved }
      }
    }
  }
}`;

const PipelineIdentitySchema = Schema.Struct({ id: Schema.String, status: Schema.String });
const JobCountSchema = Schema.NullOr(Schema.Struct({ count: Schema.Int }));
// GitLab's connection `count` stops at its default limit and answers `limit + 1` above it.
const JOB_COUNT_LIMIT = 1000;

const decodeMergeRequestWatchFingerprint = decodeGraphQlMergeRequestJson(
  Schema.Struct({
    state: Schema.String,
    mergeStatusEnum: Schema.NullOr(Schema.String),
    detailedMergeStatus: OptionalString,
    conflicts: Schema.Boolean,
    diffHeadSha: Schema.NullOr(Schema.String),
    userPermissions: Schema.Struct({ updateMergeRequest: Schema.Boolean }),
    headPipeline: Schema.NullOr(
      Schema.Struct({
        ...PipelineIdentitySchema.fields,
        succeeded: JobCountSchema,
        failed: JobCountSchema,
        stopped: JobCountSchema,
        jobs: Schema.NullOr(
          Schema.Struct({
            pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
            nodes: Schema.Array(
              Schema.NullOr(
                Schema.Struct({
                  name: Schema.NullOr(Schema.String),
                  status: Schema.NullOr(Schema.String),
                  downstreamPipeline: Schema.NullOr(PipelineIdentitySchema),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
    userNotesCount: Schema.NullOr(Schema.Int),
    notes: Schema.Struct({
      nodes: Schema.Array(
        Schema.NullOr(
          Schema.Struct({
            lastEditedAt: Schema.NullOr(Schema.String),
            lastEditedBy: Schema.NullOr(Schema.Struct({ username: Schema.NullOr(Schema.String) })),
            resolved: Schema.NullOr(Schema.Boolean),
          }),
        ),
      ),
    }),
  }),
);

/** Null when GitLab returned no merge request, so the watch falls back to full reads. */
export function decodeMergeRequestWatchFingerprintJson(
  raw: string,
): Result.Result<ProviderChangeRequestWatchFingerprint | null, DecodeFailure> {
  return Result.map(decodeMergeRequestWatchFingerprint(raw), (decoded) => {
    const mr = decoded.data.project?.mergeRequest;
    if (mr == null) return null;
    const newestEdit = mr.notes.nodes.reduce((newest, note) => {
      const editedAt = textEditedAt(note);
      return editedAt !== null && editedAt > newest ? editedAt : newest;
    }, "");
    const pipeline = mr.headPipeline;
    const jobCounts = [pipeline?.succeeded, pipeline?.failed, pipeline?.stopped].map(
      (jobs) => jobs?.count ?? null,
    );
    // Past a capped count or the first bridge page, a job can settle without moving the status.
    const seesEveryJob =
      pipeline?.jobs?.pageInfo.hasNextPage !== true &&
      jobCounts.every((count) => count === null || count <= JOB_COUNT_LIMIT);
    const bridges = (pipeline?.jobs?.nodes ?? [])
      .flatMap((job) =>
        job === null
          ? []
          : [
              [job.name, job.status, job.downstreamPipeline?.id, job.downstreamPipeline?.status]
                .map((part) => part ?? "")
                .join(":"),
            ],
      )
      .toSorted()
      .join(",");
    return {
      status: [
        mr.state,
        mr.mergeStatusEnum ?? "",
        mr.detailedMergeStatus ?? "",
        mr.conflicts,
        mr.diffHeadSha ?? "",
        pipeline?.id ?? "",
        pipeline?.status ?? "",
        jobCounts.map((count) => count ?? "").join("/"),
        bridges,
      ].join(" "),
      remarks: [mr.userNotesCount ?? "", newestEdit].join(" "),
      // GraphQL never asks GitLab to recheck mergeability. The REST detail read does, but only for
      // viewers who can update the merge request, so only they keep detail reads going until it settles.
      coversDetail:
        seesEveryJob &&
        (mr.conflicts ||
          !mr.userPermissions.updateMergeRequest ||
          mr.mergeStatusEnum === "CAN_BE_MERGED" ||
          mr.mergeStatusEnum === "CANNOT_BE_MERGED"),
    };
  });
}
