import {
  pullRequestMergeabilityFromHost,
  pullRequestStateFromHost,
  trimOptionalString as trimmed,
} from "@exodus/source-control-core/server/pullRequestUtils";
import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import type * as Cause from "effect/Cause";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type {
  PullRequestActor,
  PullRequestCheck,
  PullRequestCheckStatus,
  PullRequestLabel,
  PullRequestMergeability,
  PullRequestMergeCapabilities,
  PullRequestMergeMethod,
  PullRequestReaction,
  PullRequestReactionContent,
  PullRequestReferenceCandidate,
  PullRequestReviewerCandidate,
  PullRequestState,
} from "@exodus/contracts/workspace";
import { decodeJsonResult } from "@exodus/shared/schemaJson";

export type DecodeFailure = Cause.Cause<Schema.SchemaError>;

export const OptionalString = Schema.optional(Schema.NullOr(Schema.String));

/** Unknown pipeline or merge status values must not fail the whole payload. */
export const RawUserSchema = Schema.Struct({
  id: Schema.optional(Schema.Int),
  username: Schema.String,
  name: OptionalString,
  avatar_url: OptionalString,
});

const RawPipelineSchema = Schema.Struct({
  id: Schema.optional(Schema.NullOr(Schema.Int)),
  project_id: Schema.optional(Schema.NullOr(Schema.Int)),
  status: OptionalString,
  web_url: OptionalString,
  source: OptionalString,
});

const RawTriggerJobSchema = Schema.Struct({
  name: Schema.String,
  allow_failure: Schema.optional(Schema.NullOr(Schema.Boolean)),
  downstream_pipeline: Schema.optional(Schema.NullOr(RawPipelineSchema)),
});

export const RawDiffRefs = Schema.Struct({
  base_sha: Schema.String,
  head_sha: Schema.String,
  start_sha: Schema.String,
});

const RawMergeRequestDiffRefs = Schema.Struct({
  base_sha: Schema.NullOr(Schema.String),
  head_sha: Schema.NullOr(Schema.String),
  start_sha: Schema.NullOr(Schema.String),
});

/** `with_labels_details=true` returns label objects; hosts that ignore it still send names. */
const RawLabelRefSchema = Schema.Union([
  Schema.String,
  Schema.Struct({
    name: Schema.String,
    color: OptionalString,
    description: OptionalString,
  }),
]);

export const RawGraphQlLabelNodeSchema = Schema.Struct({
  title: Schema.String,
  color: OptionalString,
  description: OptionalString,
});

const RawMergeRequestSchema = Schema.Struct({
  iid: Schema.Int,
  title: Schema.String,
  web_url: Schema.String,
  description: OptionalString,
  author: Schema.optional(Schema.NullOr(RawUserSchema)),
  source_branch: Schema.String,
  target_branch: Schema.String,
  sha: OptionalString,
  state: OptionalString,
  draft: Schema.optional(Schema.Boolean),
  work_in_progress: Schema.optional(Schema.Boolean),
  detailed_merge_status: OptionalString,
  merge_status: OptionalString,
  has_conflicts: Schema.optional(Schema.NullOr(Schema.Boolean)),
  created_at: Schema.String,
  updated_at: Schema.String,
  merged_at: OptionalString,
  closed_at: OptionalString,
  reviewers: Schema.optional(Schema.NullOr(Schema.Array(RawUserSchema))),
  labels: Schema.optional(Schema.NullOr(Schema.Array(RawLabelRefSchema))),
  // GitLab reports "1000+" past its counting limit.
  changes_count: OptionalString,
  head_pipeline: Schema.optional(Schema.NullOr(RawPipelineSchema)),
  user: Schema.optional(
    Schema.NullOr(Schema.Struct({ can_merge: Schema.optional(Schema.Boolean) })),
  ),
  merge_when_pipeline_succeeds: Schema.optional(Schema.NullOr(Schema.Boolean)),
  auto_merge_enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
  squash_on_merge: Schema.optional(Schema.NullOr(Schema.Boolean)),
  squash: Schema.optional(Schema.NullOr(Schema.Boolean)),
  /** Only detail reads with include_diverged_commits_count return this expensive count. */
  diverged_commits_count: Schema.optional(Schema.NullOr(Schema.Int)),
  source_project_id: Schema.optional(Schema.NullOr(Schema.Int)),
  target_project_id: Schema.optional(Schema.NullOr(Schema.Int)),
  /** Null on merge requests from the same project, where it means nothing. */
  allow_collaboration: Schema.optional(Schema.NullOr(Schema.Boolean)),
  diff_refs: Schema.optional(Schema.NullOr(RawMergeRequestDiffRefs)),
});

const RawDiffRefsSchema = Schema.Struct({
  diff_refs: Schema.optional(Schema.NullOr(RawDiffRefs)),
});

const RawRevertTargetSchema = Schema.Struct({
  title: Schema.String,
  state: Schema.String,
  target_branch: Schema.String,
  merge_commit_sha: OptionalString,
  squash_commit_sha: OptionalString,
});

const RawViewerSchema = Schema.Struct({
  username: OptionalString,
});

const RawProjectMergeSettingsSchema = Schema.Struct({
  merge_method: OptionalString,
  squash_option: OptionalString,
});

export interface GitLabDiffRefs {
  readonly baseSha: string;
  readonly headSha: string;
  readonly startSha: string;
}

export interface GitLabMergeRequestListItem {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly author: PullRequestActor | null;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly state: PullRequestState;
  readonly isDraft: boolean;
  readonly mergeability: PullRequestMergeability;
  readonly rebaseRequired?: boolean | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly reviewRequestLogins: ReadonlyArray<string>;
  readonly labels: ReadonlyArray<PullRequestLabel>;
}

export interface GitLabMergeRequestDetail extends GitLabMergeRequestListItem {
  readonly body: string;
  readonly changedFiles: number;
  readonly mergedAt: string | null;
  readonly closedAt: string | null;
  readonly reviewers: ReadonlyArray<PullRequestActor>;
  readonly checks: ReadonlyArray<PullRequestCheck>;
  readonly viewerCanMerge: boolean;
  /** Read only for a closed or merged merge request; absent on an open one. */
  readonly viewerCanDeleteBranch?: boolean;
  /** Set by the detail read, which asks GraphQL; REST carries no label permission. */
  readonly viewerCanEditLabels?: boolean;
  /** Every reviewer id, even one without a username to show, since writes replace the set. */
  readonly reviewerIds: ReadonlyArray<number>;
  /** The candidate list leads with these, since one page of project users need not reach them. */
  readonly reviewerUsers: ReadonlyArray<PullRequestActor & { readonly id: number }>;
  readonly autoMergeEnabled?: boolean;
  readonly autoMergeMethod?: PullRequestMergeMethod;
  /** Absent means not counted, not up to date. */
  readonly divergedCommits?: number;
  readonly headSha?: string;
  readonly diffRefs?: GitLabDiffRefs;
  /** On a fork the pipeline often belongs to the source project, not the target. */
  readonly headPipeline?: { readonly id: number; readonly projectId: number };
  /** Whether target maintainers may push to the source branch. Only set on merge requests from forks. */
  readonly maintainerCanModify?: boolean;
  readonly viewerCanEditMaintainerEdits?: boolean;
}

export function toActor(raw: Schema.Schema.Type<typeof RawUserSchema> | null | undefined) {
  const login = trimmed(raw?.username);
  return login === null
    ? null
    : { login, name: trimmed(raw?.name), avatarUrl: trimmed(raw?.avatar_url) };
}

export function toState(
  raw: Pick<Schema.Schema.Type<typeof RawMergeRequestSchema>, "state" | "merged_at">,
): PullRequestState {
  return pullRequestStateFromHost({ state: raw.state, mergedAt: raw.merged_at });
}

export function toMergeability(
  raw: Pick<Schema.Schema.Type<typeof RawMergeRequestSchema>, "has_conflicts" | "merge_status">,
): PullRequestMergeability {
  if (raw.has_conflicts === true) return "conflicting";
  return pullRequestMergeabilityFromHost(raw.merge_status);
}

export function toLabels(
  raw: ReadonlyArray<typeof RawLabelRefSchema.Type> | null | undefined,
): ReadonlyArray<PullRequestLabel> {
  return (raw ?? []).flatMap((label): ReadonlyArray<PullRequestLabel> => {
    if (typeof label === "string") {
      const name = trimmed(label);
      return name === null ? [] : [{ name, color: null }];
    }
    const name = trimmed(label.name);
    return name === null
      ? []
      : [{ name, color: trimmed(label.color), description: trimmed(label.description) }];
  });
}

function toChangedFiles(value: string | null | undefined): number {
  const parsed = Number.parseInt(value?.trim() ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function toPipelineStatus(value: string | null | undefined): PullRequestCheckStatus {
  switch (value?.trim().toLowerCase()) {
    case "success":
      return "success";
    case "failed":
      return "failure";
    case "canceled":
    case "canceling":
      return "cancelled";
    case "skipped":
      return "skipped";
    case "manual":
      return "neutral";
    default:
      return "pending";
  }
}

function toDiffRefs(raw: Schema.Schema.Type<typeof RawDiffRefs>): GitLabDiffRefs {
  return { baseSha: raw.base_sha, headSha: raw.head_sha, startSha: raw.start_sha };
}

function toChecks(
  raw: Schema.Schema.Type<typeof RawMergeRequestSchema>,
): ReadonlyArray<PullRequestCheck> {
  const pipeline = raw.head_pipeline;
  if (!pipeline) return [];
  return [
    {
      name: "Pipeline",
      status: toPipelineStatus(pipeline.status),
      description: trimmed(pipeline.source),
      url: trimmed(pipeline.web_url),
    },
  ];
}

function toListItem(
  raw: Schema.Schema.Type<typeof RawMergeRequestSchema>,
): GitLabMergeRequestListItem {
  const detailedMergeStatus = raw.detailed_merge_status?.trim().toLowerCase();
  return {
    number: raw.iid,
    title: raw.title,
    url: raw.web_url,
    author: toActor(raw.author),
    headBranch: raw.source_branch,
    baseBranch: raw.target_branch,
    state: toState(raw),
    isDraft: raw.draft ?? raw.work_in_progress ?? false,
    mergeability: toMergeability(raw),
    rebaseRequired:
      detailedMergeStatus === "need_rebase"
        ? true
        : detailedMergeStatus === "mergeable"
          ? false
          : undefined,
    additions: 0,
    deletions: 0,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    reviewRequestLogins: (raw.reviewers ?? []).flatMap((reviewer) => {
      const login = trimmed(reviewer.username);
      return login === null ? [] : [login];
    }),
    labels: toLabels(raw.labels),
  };
}

function toDetail(raw: Schema.Schema.Type<typeof RawMergeRequestSchema>): GitLabMergeRequestDetail {
  const listItem = toListItem(raw);
  const headSha = trimmed(raw.sha);
  const refs = raw.diff_refs;
  const diffRefs =
    refs && refs.base_sha !== null && refs.head_sha !== null && refs.start_sha !== null
      ? toDiffRefs({ base_sha: refs.base_sha, head_sha: refs.head_sha, start_sha: refs.start_sha })
      : null;
  const autoMerge =
    raw.merge_when_pipeline_succeeds == null && raw.auto_merge_enabled == null
      ? undefined
      : raw.merge_when_pipeline_succeeds === true || raw.auto_merge_enabled === true;
  return {
    ...listItem,
    body: raw.description ?? "",
    changedFiles: toChangedFiles(raw.changes_count),
    mergedAt: trimmed(raw.merged_at),
    closedAt: trimmed(raw.closed_at),
    reviewers: (raw.reviewers ?? []).flatMap((reviewer) => {
      const actor = toActor(reviewer);
      return actor === null ? [] : [actor];
    }),
    checks: toChecks(raw),
    viewerCanMerge: raw.user?.can_merge !== false,
    reviewerIds: (raw.reviewers ?? []).flatMap((reviewer) =>
      reviewer.id === undefined ? [] : [reviewer.id],
    ),
    reviewerUsers: (raw.reviewers ?? []).flatMap((reviewer) => {
      const actor = toActor(reviewer);
      return actor === null || reviewer.id === undefined ? [] : [{ ...actor, id: reviewer.id }];
    }),
    ...(autoMerge === undefined ? {} : { autoMergeEnabled: autoMerge }),
    ...(autoMerge === true && raw.squash_on_merge === true
      ? { autoMergeMethod: "squash" as const }
      : {}),
    ...(raw.diverged_commits_count == null ? {} : { divergedCommits: raw.diverged_commits_count }),
    ...(headSha === null ? {} : { headSha }),
    ...(diffRefs === null ? {} : { diffRefs }),
    ...(raw.head_pipeline?.id == null || raw.head_pipeline.project_id == null
      ? {}
      : { headPipeline: { id: raw.head_pipeline.id, projectId: raw.head_pipeline.project_id } }),
    ...(raw.source_project_id != null &&
    raw.target_project_id != null &&
    raw.source_project_id !== raw.target_project_id
      ? { maintainerCanModify: raw.allow_collaboration === true }
      : {}),
  };
}

export const decodeUnknownList = decodeJsonResult(Schema.Array(Schema.Unknown));
const decodeMergeRequest = decodeJsonResult(RawMergeRequestSchema);
const decodeDiffRefs = decodeJsonResult(RawDiffRefsSchema);
const decodeRevertTarget = decodeJsonResult(RawRevertTargetSchema);
const decodeViewer = decodeJsonResult(RawViewerSchema);
const decodeProjectMergeSettings = decodeJsonResult(RawProjectMergeSettingsSchema);

/** Shared `data.project.mergeRequest` envelope decoder factory across GitLab GraphQL queries. */
export function decodeGraphQlMergeRequestJson<A, E>(
  mergeRequest: Schema.Codec<A, E, never, never>,
) {
  return decodeJsonResult(
    Schema.Struct({
      data: Schema.Struct({
        project: Schema.NullOr(
          Schema.Struct({
            mergeRequest: Schema.NullOr(mergeRequest),
          }),
        ),
      }),
    }),
  );
}

export interface GitLabProjectUsers {
  readonly candidates: ReadonlyArray<PullRequestReviewerCandidate>;
  /** Count before decoding to avoid ending pagination on skipped rows. */
  readonly rawCount: number;
}

export interface GitLabMergeRequestListBatch {
  readonly items: ReadonlyArray<GitLabMergeRequestListItem>;
  readonly rawIndexes: ReadonlyArray<number>;
  readonly rawCount: number;
}

export function decodeMergeRequestListJson(
  raw: string,
): Result.Result<GitLabMergeRequestListBatch, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const items: GitLabMergeRequestListItem[] = [];
  const rawIndexes: number[] = [];
  for (const { item, index } of forgeHttp.collectValidItemsWithIndexes(
    RawMergeRequestSchema,
    decoded.success,
  )) {
    items.push(toListItem(item));
    rawIndexes.push(index);
  }
  return Result.succeed({ items, rawIndexes, rawCount: decoded.success.length });
}

export function decodeMergeRequestDetailJson(
  raw: string,
): Result.Result<GitLabMergeRequestDetail, DecodeFailure> {
  return Result.map(decodeMergeRequest(raw), toDetail);
}

export interface GitLabTriggerJobChecks {
  readonly checks: ReadonlyArray<PullRequestCheck>;
  readonly rawCount: number;
}

/**
 * Without `strategy: depend` a trigger job succeeds as soon as it starts its downstream
 * pipeline, so the head pipeline stays green when that pipeline fails. Each row carries the
 * downstream pipeline's own status instead of the trigger job's.
 */
export function decodeTriggerJobChecksJson(
  raw: string,
): Result.Result<GitLabTriggerJobChecks, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const checks: PullRequestCheck[] = [];
  for (const job of forgeHttp.collectValidItems(RawTriggerJobSchema, decoded.success)) {
    const name = trimmed(job.name);
    const downstream = job.downstream_pipeline;
    if (name === null || !downstream) continue;
    const status = toPipelineStatus(downstream.status);
    checks.push({
      name,
      // The same reading as `manual`: GitLab was told this failure does not fail the pipeline.
      status: status === "failure" && job.allow_failure === true ? "neutral" : status,
      description: "Downstream pipeline",
      url: trimmed(downstream.web_url),
    });
  }
  return Result.succeed({ checks, rawCount: decoded.success.length });
}

export function decodeViewerJson(raw: string): Result.Result<string | null, DecodeFailure> {
  return Result.map(decodeViewer(raw), (viewer) => trimmed(viewer.username));
}

export function decodeProjectUsersJson(
  raw: string,
): Result.Result<GitLabProjectUsers, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const candidates: PullRequestReviewerCandidate[] = [];
  for (const user of forgeHttp.collectValidItems(RawUserSchema, decoded.success)) {
    if (user.id === undefined) continue;
    const actor = toActor(user);
    if (actor === null) continue;
    candidates.push({
      ...actor,
      id: String(user.id),
      kind: "user",
      isRequested: false,
    });
  }
  return Result.succeed({ candidates, rawCount: decoded.success.length });
}

const RawReferenceSchema = Schema.Struct({
  iid: Schema.Number,
  title: Schema.String,
  state: Schema.String,
});

/** A list of issues (`#`) or merge requests (`!`), as composers reference them. */
export function decodeReferenceCandidatesJson(
  raw: string,
  kind: PullRequestReferenceCandidate["kind"],
): Result.Result<
  { readonly items: ReadonlyArray<PullRequestReferenceCandidate>; readonly rawCount: number },
  DecodeFailure
> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) return Result.fail(decoded.failure);
  const items: PullRequestReferenceCandidate[] = [];
  for (const reference of forgeHttp.collectValidItems(RawReferenceSchema, decoded.success)) {
    if (!Number.isInteger(reference.iid) || reference.iid < 1) continue;
    const { iid, title, state } = reference;
    items.push({
      reference: `${kind === "issue" ? "#" : "!"}${iid}`,
      kind,
      number: iid,
      title,
      state: state === "merged" ? "merged" : state === "opened" ? "open" : "closed",
    });
  }
  return Result.succeed({ items, rawCount: decoded.success.length });
}

const RawLabelSchema = Schema.Struct({
  name: Schema.String,
  color: OptionalString,
  description: OptionalString,
  archived: Schema.optional(Schema.Boolean),
});
const decodeLabel = decodeJsonResult(RawLabelSchema);

export function decodeLabelNameJson(raw: string): Result.Result<string | null, DecodeFailure> {
  return Result.map(decodeLabel(raw), (label) => trimmed(label.name));
}

export interface GitLabProjectLabel extends PullRequestLabel {
  readonly description: string | null;
  readonly archived: boolean;
}

export interface GitLabProjectLabels {
  readonly labels: ReadonlyArray<GitLabProjectLabel>;
  readonly rawCount: number;
}

export function decodeProjectLabelsJson(
  raw: string,
): Result.Result<GitLabProjectLabels, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const labels: GitLabProjectLabel[] = [];
  for (const label of forgeHttp.collectValidItems(RawLabelSchema, decoded.success)) {
    const name = trimmed(label.name);
    if (name !== null) {
      labels.push({
        name,
        color: trimmed(label.color),
        description: trimmed(label.description),
        archived: label.archived === true,
      });
    }
  }
  return Result.succeed({ labels, rawCount: decoded.success.length });
}

export function decodeProjectMergeCapabilitiesJson(
  raw: string,
): Result.Result<PullRequestMergeCapabilities, DecodeFailure> {
  return Result.map(decodeProjectMergeSettings(raw), (settings) => {
    const mergeMethod = settings.merge_method?.trim().toLowerCase();
    const squashOption = settings.squash_option?.trim().toLowerCase();
    return {
      merge: mergeMethod === "merge",
      rebase: mergeMethod === "rebase_merge" || mergeMethod === "ff",
      squash:
        squashOption === "always" ||
        squashOption === "default_on" ||
        squashOption === "default_off",
    };
  });
}

export function decodeDiffRefsJson(
  raw: string,
): Result.Result<GitLabDiffRefs | null, DecodeFailure> {
  return Result.map(decodeDiffRefs(raw), (decoded) =>
    decoded.diff_refs ? toDiffRefs(decoded.diff_refs) : null,
  );
}

export interface GitLabRevertTarget {
  readonly merged: boolean;
  readonly title: string;
  readonly targetBranch: string;
  /** Null for a fast-forward merge without squash, which records neither SHA. */
  readonly commitSha: string | null;
}

export function decodeRevertTargetJson(
  raw: string,
): Result.Result<GitLabRevertTarget, DecodeFailure> {
  return Result.map(decodeRevertTarget(raw), (mr) => ({
    merged: mr.state === "merged",
    title: mr.title,
    targetBranch: mr.target_branch,
    commitSha: trimmed(mr.merge_commit_sha) ?? trimmed(mr.squash_commit_sha),
  }));
}

const decodeBranch = decodeJsonResult(
  Schema.Struct({
    default: Schema.optional(Schema.NullOr(Schema.Boolean)),
    commit: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          id: Schema.String,
          authored_date: OptionalString,
        }),
      ),
    ),
  }),
);

export function decodeBranchJson(raw: string): Result.Result<
  {
    readonly isDefault: boolean;
    readonly headSha: string | null;
    readonly headAuthoredDate: string | null;
  },
  DecodeFailure
> {
  return Result.map(decodeBranch(raw), (branch) => ({
    isDefault: branch.default === true,
    headSha: trimmed(branch.commit?.id),
    headAuthoredDate: trimmed(branch.commit?.authored_date),
  }));
}

const GITLAB_AWARD_BY_CONTENT: Readonly<Record<PullRequestReactionContent, string>> = {
  "thumbs-up": "thumbsup",
  "thumbs-down": "thumbsdown",
  laugh: "laughing",
  hooray: "tada",
  confused: "confused",
  heart: "heart",
  rocket: "rocket",
  eyes: "eyes",
};

const CONTENT_BY_GITLAB_AWARD: Readonly<Record<string, PullRequestReactionContent>> =
  Object.fromEntries(
    Object.entries(GITLAB_AWARD_BY_CONTENT).map(([content, name]) => [name, content]),
  ) as Readonly<Record<string, PullRequestReactionContent>>;

export function gitLabAwardName(content: PullRequestReactionContent): string {
  return GITLAB_AWARD_BY_CONTENT[content];
}

export const RawAwardEmojiNodesSchema = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      nodes: Schema.optional(
        Schema.NullOr(
          Schema.Array(
            Schema.NullOr(
              Schema.Struct({
                name: OptionalString,
                user: Schema.optional(Schema.NullOr(Schema.Struct({ username: OptionalString }))),
              }),
            ),
          ),
        ),
      ),
    }),
  ),
);

export function toReactions(
  nodes: Schema.Schema.Type<typeof RawAwardEmojiNodesSchema>,
  viewer: string | null,
): ReadonlyArray<PullRequestReaction> {
  const normalizedViewer = viewer?.toLowerCase() ?? null;
  const groups = new Map<
    PullRequestReactionContent,
    { count: number; actors: string[]; viewer: boolean }
  >();
  for (const node of nodes?.nodes ?? []) {
    const content = CONTENT_BY_GITLAB_AWARD[trimmed(node?.name)?.toLowerCase() ?? ""];
    if (content === undefined) continue;
    const username = trimmed(node?.user?.username);
    if (username === null) continue;
    const group = groups.get(content) ?? { count: 0, actors: [], viewer: false };
    group.count++;
    if (normalizedViewer !== null && username.toLowerCase() === normalizedViewer) {
      group.viewer = true;
    } else {
      group.actors.push(username);
    }
    groups.set(content, group);
  }
  return [...groups].flatMap(([content, group]) =>
    group.count === 0
      ? []
      : [{ content, count: group.count, actors: group.actors, viewerHasReacted: group.viewer }],
  );
}

/**
 * Resolving a thread moves lastEditedAt on every note in it; only lastEditedBy marks a text
 * edit, and a resolved note's stamp may be the resolve rather than that edit.
 */
export function textEditedAt(
  note: {
    readonly lastEditedAt?: string | null | undefined;
    readonly lastEditedBy?: { readonly username?: string | null | undefined } | null | undefined;
    readonly resolved?: boolean | null | undefined;
  } | null,
): string | null {
  const editedAt = trimmed(note?.lastEditedAt);
  return editedAt !== null &&
    trimmed(note?.lastEditedBy?.username) !== null &&
    note?.resolved !== true
    ? editedAt
    : null;
}

const RawAwardSchema = Schema.Struct({
  id: Schema.Int,
  name: OptionalString,
  user: Schema.optional(Schema.NullOr(Schema.Struct({ username: OptionalString }))),
});

type GitLabAward = typeof RawAwardSchema.Type;

/** A page of REST `award_emoji`; a row that cannot be read is skipped. */
export function decodeAwardListJson(
  raw: string,
): Result.Result<ReadonlyArray<GitLabAward>, DecodeFailure> {
  return Result.map(decodeUnknownList(raw), (rows) =>
    forgeHttp.collectValidItems(RawAwardSchema, rows),
  );
}

export function awardReactions(
  awards: ReadonlyArray<GitLabAward>,
  viewer: string | null,
): ReadonlyArray<PullRequestReaction> {
  return toReactions({ nodes: awards }, viewer);
}

export function decodeOwnAwardIdJson(
  raw: string,
  input: { readonly content: PullRequestReactionContent; readonly viewer: string },
): Result.Result<{ readonly id: number | null; readonly empty: boolean }, DecodeFailure> {
  const decoded = decodeUnknownList(raw);
  if (!Result.isSuccess(decoded)) {
    return Result.fail(decoded.failure);
  }
  const name = gitLabAwardName(input.content);
  for (const value of forgeHttp.collectValidItems(RawAwardSchema, decoded.success)) {
    if (trimmed(value.name)?.toLowerCase() !== name) continue;
    if (trimmed(value.user?.username) !== input.viewer) continue;
    return Result.succeed({ id: value.id, empty: false });
  }
  return Result.succeed({ id: null, empty: decoded.success.length === 0 });
}
