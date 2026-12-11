import * as forgeHttp from "@exodus/source-control-core/server/forgeHttp";
import * as Effect from "effect/Effect";
import type {
  PullRequestCheck,
  PullRequestReaction,
  PullRequestReferenceSigil,
} from "@exodus/contracts/workspace";

import type { GlabTransport } from "../cli/gitLabTransport.ts";
import { decodeDiscussionsJson, decodeNotesJson } from "./gitLabMergeRequestConversationJson.ts";
import {
  CONVERSATION_PAGES,
  GitLabViewerUnavailableError,
  isOptionalReadFailure,
  MAX_PAGE_SIZE,
  orWhenUnanswered,
  type GitLabPullRequestCliError,
} from "./gitLabMergeRequestErrors.ts";
import {
  colourLabels,
  hostSearchParams,
  mergeReferencePages,
  projectPath,
  query,
  REFERENCE_PAGE_SIZE,
  referenceSearches,
  searchParams,
} from "./gitLabMergeRequestFilters.ts";
import {
  AWARD_EMOJI_GRAPHQL_QUERY,
  decodeAwardEmojiJson,
  decodePipelineStageChecksJson,
  PIPELINE_STAGES_GRAPHQL_QUERY,
} from "./gitLabMergeRequestGraphQl.ts";
import {
  decodeMergeRequestDetailJson,
  decodeProjectLabelsJson,
  decodeProjectMergeCapabilitiesJson,
  decodeProjectUsersJson,
  decodeReferenceCandidatesJson,
  decodeTriggerJobChecksJson,
  decodeViewerJson,
  type GitLabDiffRefs,
  type GitLabMergeRequestDetail,
  type GitLabProjectUsers,
} from "./gitLabMergeRequestJson.ts";
import {
  decodeLabelPermissionJson,
  decodeMaintainerEditsPermissionJson,
  LABEL_PERMISSION_GRAPHQL_QUERY,
  MAINTAINER_EDITS_PERMISSION_GRAPHQL_QUERY,
} from "./gitLabMergeRequestListGraphQl.ts";
import { sourceBranch } from "./gitLabMergeRequestWrites.ts";

export function mergeRequestDetail(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  },
): Effect.Effect<GitLabMergeRequestDetail, GitLabPullRequestCliError> {
  return transport.readDecoded({
    cwd: input.cwd,
    host: input.host,
    path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}?${query([
      ["include_diverged_commits_count", "true"],
    ])}`,
    operation: "getMergeRequestDetail",
    allowTruncated: true,
    decode: (raw) => decodeMergeRequestDetailJson(raw),
  });
}

// Best-effort: a trigger job read that fails, or a full page that may have left out the one
// whose pipeline failed, adds no rows and leaves the detail as it was.
function triggerJobChecks(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly pipeline: { readonly id: number; readonly projectId: number };
  },
): Effect.Effect<ReadonlyArray<PullRequestCheck>> {
  return transport
    .readDecoded({
      cwd: input.cwd,
      // `bridges` rather than `trigger_jobs`: GitLab 19.2 deprecates it but still serves it, and
      // older self-managed installs know no other name.
      path: `projects/${input.pipeline.projectId}/pipelines/${input.pipeline.id}/bridges?${query([
        ["per_page", String(MAX_PAGE_SIZE)],
      ])}`,
      operation: "getTriggerJobChecks",
      allowTruncated: true,
      decode: (raw) => decodeTriggerJobChecksJson(raw),
    })
    .pipe(
      Effect.map((decoded) => (decoded.rawCount < MAX_PAGE_SIZE ? decoded.checks : [])),
      Effect.orElseSucceed((): ReadonlyArray<PullRequestCheck> => []),
    );
}

// Best-effort: stages that can't be read keep the merge request's single pipeline check.
function pipelineStageChecks(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly url: string;
  },
): Effect.Effect<ReadonlyArray<PullRequestCheck> | null> {
  return URL.canParse(input.url)
    ? transport
        .graphql({
          cwd: input.cwd,
          host: input.host,
          operation: "getPipelineStageChecks",
          query: PIPELINE_STAGES_GRAPHQL_QUERY,
          variables: { fullPath: input.repository, iid: String(input.number) },
          decode: (raw) => decodePipelineStageChecksJson(raw, new URL(input.url).origin),
          allowTruncated: true,
        })
        .pipe(Effect.orElseSucceed(() => null))
    : Effect.succeed(null);
}

export const getMergeRequestDetailHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.getMergeRequestDetail")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly downstreamChecks?: boolean;
    readonly maintainerEdits?: boolean;
  }) {
    const [read, extras] = yield* Effect.all(
      [
        mergeRequestDetail(transport, input),
        orWhenUnanswered(
          transport.graphql({
            cwd: input.cwd,
            host: input.host,
            operation: "getLabelPermission",
            query: LABEL_PERMISSION_GRAPHQL_QUERY,
            variables: { fullPath: input.repository, iid: String(input.number) },
            decode: decodeLabelPermissionJson,
            allowTruncated: true,
          }),
          { viewerCanEditLabels: false, labels: null },
        ),
      ],
      { concurrency: 2 },
    );
    const labeled = { ...read, labels: colourLabels(read.labels, extras.labels) };
    const viewerCanEditLabels = extras.viewerCanEditLabels;
    // Only a closed or merged merge request offers its branch for deletion, and only an open
    // fork's has maintainer edits to change, so each extra read is skipped elsewhere.
    const enriched =
      labeled.state === "open"
        ? input.maintainerEdits === false || labeled.maintainerCanModify === undefined
          ? { ...labeled, viewerCanEditLabels }
          : {
              ...labeled,
              viewerCanEditLabels,
              viewerCanEditMaintainerEdits: yield* orWhenUnanswered(
                transport.graphql({
                  cwd: input.cwd,
                  host: input.host,
                  operation: "getMaintainerEditsPermission",
                  query: MAINTAINER_EDITS_PERMISSION_GRAPHQL_QUERY,
                  variables: { fullPath: input.repository, iid: String(input.number) },
                  decode: decodeMaintainerEditsPermissionJson,
                  allowTruncated: true,
                }),
                false,
              ),
            }
        : {
            ...labeled,
            viewerCanEditLabels,
            viewerCanDeleteBranch: yield* orWhenUnanswered(
              sourceBranch(transport, input).pipe(
                Effect.map((source) => source?.canDelete === true),
              ),
              false,
            ),
          };
    if (input.downstreamChecks === false || enriched.headPipeline === undefined) return enriched;
    // The stages already carry each trigger job's downstream pipeline.
    const stages = yield* pipelineStageChecks(transport, { ...input, url: enriched.url });
    if (stages !== null) return { ...enriched, checks: stages };
    const downstream = yield* triggerJobChecks(transport, {
      cwd: input.cwd,
      pipeline: enriched.headPipeline,
    });
    return downstream.length === 0
      ? enriched
      : { ...enriched, checks: [...enriched.checks, ...downstream] };
  });

export function viewerUsername(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: { readonly cwd: string; readonly host?: string | undefined },
): Effect.Effect<string, GitLabPullRequestCliError> {
  return transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: "user",
      operation: "getViewerUsername",
      allowTruncated: true,
      decode: (raw) => decodeViewerJson(raw),
    })
    .pipe(
      Effect.filterOrFail(
        (username): username is string => username !== null,
        () => new GitLabViewerUnavailableError({ command: "glab", cwd: input.cwd }),
      ),
    );
}

function projectUsers(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly search?: string | undefined;
  },
): Effect.Effect<GitLabProjectUsers, GitLabPullRequestCliError> {
  return transport.readDecoded({
    cwd: input.cwd,
    host: input.host,
    path: `projects/${projectPath(input.repository)}/users?${query([
      ["per_page", String(MAX_PAGE_SIZE)],
      ...hostSearchParams(input.search),
    ])}`,
    operation: "listReviewerCandidates",
    allowTruncated: true,
    decode: (raw) => decodeProjectUsersJson(raw),
  });
}

function projectLabels(
  transport: GlabTransport<GitLabPullRequestCliError>,
  input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly search?: string | undefined;
  },
) {
  return transport
    .readDecoded({
      cwd: input.cwd,
      host: input.host,
      path: `projects/${projectPath(input.repository)}/labels?${query([
        ["per_page", String(MAX_PAGE_SIZE)],
        ["include_ancestor_groups", "true"],
        ...searchParams(input.search),
      ])}`,
      operation: "listProjectLabels",
      allowTruncated: true,
      decode: (raw) => decodeProjectLabelsJson(raw),
    })
    .pipe(
      Effect.map((decoded) => ({
        labels: decoded.labels,
        truncated: decoded.rawCount >= MAX_PAGE_SIZE,
      })),
    );
}

export const getProjectMergeCapabilitiesHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.getProjectMergeCapabilities")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
    }) =>
      transport.readDecoded({
        cwd: input.cwd,
        host: input.host,
        path: `projects/${projectPath(input.repository)}?license=false`,
        operation: "getProjectMergeCapabilities",
        allowTruncated: true,
        decode: (raw) => decodeProjectMergeCapabilitiesJson(raw),
      }),
  );

export const listProjectLabelsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listProjectLabels")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly search?: string | undefined;
    }) =>
      projectLabels(transport, input).pipe(
        Effect.map(({ labels, truncated }) => ({
          items: labels.map(({ name, color }) => ({ name, color })),
          truncated,
        })),
      ),
  );

export const listLabelCandidatesHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listLabelCandidates")(function* (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) {
    const [mergeRequest, project] = yield* Effect.all(
      [mergeRequestDetail(transport, input), projectLabels(transport, input)],
      { concurrency: 2 },
    );
    const applied = new Set(mergeRequest.labels.map((label) => label.name));
    const listed = new Set(project.labels.map((label) => label.name));
    return {
      // GitLab's own picker hides archived labels. Applied ones stay so they can be removed,
      // as do applied labels past the project's first page.
      candidates: [
        ...mergeRequest.labels
          .filter((label) => !listed.has(label.name))
          .map((label) => ({ ...label, description: null, isApplied: true })),
        ...project.labels
          .filter((label) => !label.archived || applied.has(label.name))
          .map(({ archived: _archived, ...label }) => ({
            ...label,
            isApplied: applied.has(label.name),
          })),
      ],
      truncated: project.truncated,
    };
  });

export const listProjectUsersHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listProjectUsers")(
    (input: {
      readonly cwd: string;
      readonly host?: string | undefined;
      readonly repository: string;
      readonly search?: string | undefined;
    }) =>
      projectUsers(transport, input).pipe(
        Effect.map(({ candidates, rawCount }) => ({
          items: candidates.map(({ login, name, avatarUrl }) => ({ login, name, avatarUrl })),
          truncated: rawCount >= MAX_PAGE_SIZE,
        })),
      ),
  );

export const listNotesHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listNotes")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) {
    return forgeHttp
      .paginatePageNumber({
        maxPages: CONVERSATION_PAGES,
        fetchPage: (page) =>
          transport.readDecoded({
            cwd: input.cwd,
            host: input.host,
            path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/notes?${query(
              [
                ["per_page", String(MAX_PAGE_SIZE)],
                ["page", String(page)],
                ["order_by", "created_at"],
                ["sort", "asc"],
              ],
            )}`,
            operation: "listNotes",
            allowTruncated: true,
            decode: (raw) => decodeNotesJson(raw),
          }),
        extract: (decoded, page) => ({
          items: decoded.comments,
          nextPage: decoded.rawCount < MAX_PAGE_SIZE ? null : page + 1,
        }),
      })
      .pipe(Effect.map(({ items: comments, truncated }) => ({ comments, truncated })));
  });

export const listReactionsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listReactions")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) {
    return forgeHttp
      .paginateCursor({
        maxPages: CONVERSATION_PAGES,
        detectCycles: false,
        fetchPage: (cursor) =>
          transport.graphql({
            cwd: input.cwd,
            host: input.host,
            operation: "listReactions",
            query: AWARD_EMOJI_GRAPHQL_QUERY,
            variables: { fullPath: input.repository, iid: String(input.number), cursor },
            decode: decodeAwardEmojiJson,
            allowTruncated: true,
          }),
        extract: (page) => ({ items: [page], nextCursor: page.nextCursor }),
      })
      .pipe(
        Effect.map(({ items: pages }) => {
          const reactions = pages[0]?.reactions ?? [];
          const reactionsByNoteId = new Map<string, ReadonlyArray<PullRequestReaction>>();
          const editedAtByNoteId = new Map<string, string>();
          const botLogins = new Set<string>();
          for (const page of pages) {
            for (const [id, entry] of page.reactionsByNoteId) reactionsByNoteId.set(id, entry);
            for (const [id, editedAt] of page.editedAtByNoteId) editedAtByNoteId.set(id, editedAt);
            for (const login of page.botLogins) botLogins.add(login);
          }
          return { reactions, reactionsByNoteId, editedAtByNoteId, botLogins };
        }),
      );
  });

export const listDiscussionsHandler = (transport: GlabTransport<GitLabPullRequestCliError>) =>
  Effect.fn("GitLabPullRequestCli.listDiscussions")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
  }) {
    return forgeHttp
      .paginatePageNumber({
        maxPages: CONVERSATION_PAGES,
        fetchPage: (page) =>
          transport.readDecoded({
            cwd: input.cwd,
            host: input.host,
            path: `projects/${projectPath(input.repository)}/merge_requests/${input.number}/discussions?${query(
              [
                ["per_page", String(MAX_PAGE_SIZE)],
                ["page", String(page)],
              ],
            )}`,
            operation: "listDiscussions",
            allowTruncated: true,
            decode: (raw) => decodeDiscussionsJson(raw),
          }),
        extract: (decoded, page) => ({
          items: [decoded],
          // Plain notes count toward the page size even when no positioned threads survive decoding.
          nextPage: decoded.rawCount < MAX_PAGE_SIZE ? null : page + 1,
        }),
      })
      .pipe(
        Effect.map(({ items: pages, truncated }) => {
          const threads = pages.flatMap((page) => page.threads);
          const diffRefsByThreadId = new Map<string, GitLabDiffRefs>();
          const overviewFindingIds: string[] = [];
          for (const page of pages) {
            for (const [id, refs] of page.diffRefsByThreadId) diffRefsByThreadId.set(id, refs);
            overviewFindingIds.push(...page.overviewFindingIds);
          }
          return { threads, diffRefsByThreadId, overviewFindingIds, truncated };
        }),
      );
  });

export const searchProjectReferencesHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.searchProjectReferences")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly search?: string | undefined;
    readonly sigil?: PullRequestReferenceSigil | undefined;
  }) {
    return Effect.forEach(
      referenceSearches(input.search, input.sigil),
      ({ kind, params }) =>
        transport
          .readDecoded({
            cwd: input.cwd,
            host: input.host,
            path: `projects/${projectPath(input.repository)}/${
              kind === "issue" ? "issues" : "merge_requests"
            }?${query([...params, ["per_page", String(REFERENCE_PAGE_SIZE)]])}`,
            operation: "searchProjectReferences",
            allowTruncated: true,
            decode: (raw) => decodeReferenceCandidatesJson(raw, kind),
          })
          .pipe(
            // A project with issues turned off answers 403 for issues; its merge requests still
            // complete. An unusable CLI or account still reaches the caller.
            Effect.catchIf(isOptionalReadFailure, (cause) =>
              Effect.logWarning("GitLab reference search failed", {
                repository: input.repository,
                kind,
                reason: cause._tag,
              }).pipe(Effect.as({ items: [], rawCount: 0 })),
            ),
          ),
      { concurrency: "unbounded" },
    ).pipe(Effect.map(mergeReferencePages));
  });

export const listReviewerCandidatesHandler = (
  transport: GlabTransport<GitLabPullRequestCliError>,
) =>
  Effect.fn("GitLabPullRequestCli.listReviewerCandidates")(function (input: {
    readonly cwd: string;
    readonly host?: string | undefined;
    readonly repository: string;
    readonly number: number;
    readonly query?: string | undefined;
  }) {
    return Effect.all(
      [
        mergeRequestDetail(transport, input),
        projectUsers(transport, { ...input, search: input.query }),
      ],
      { concurrency: 2 },
    ).pipe(
      Effect.map(([mergeRequest, users]) => {
        const author = mergeRequest.author?.login;
        const requested = (input.query?.trim() ? [] : mergeRequest.reviewerUsers).map(
          ({ id, ...actor }) => ({
            ...actor,
            id: String(id),
            kind: "user" as const,
            isRequested: true,
          }),
        );
        const listed = new Set(requested.map((reviewer) => reviewer.id));
        // Every reviewer id, not just the ones shown above: a reviewer GitLab sent without a
        // username can still turn up on the users page, and must read as requested there or
        // choosing them would ask again instead of taking the request back.
        const requestedIds = new Set(mergeRequest.reviewerIds.map(String));
        return {
          // The reviewers lead, and come from the merge request rather than the users page:
          // that page stops at a hundred, and somebody missing from it could not be taken off.
          // The author is dropped rather than shown unusable: GitLab refuses to make the person
          // who opened a merge request its reviewer.
          candidates: [
            ...requested,
            ...users.candidates
              .filter((candidate) => candidate.login !== author && !listed.has(candidate.id))
              .map((candidate) =>
                requestedIds.has(candidate.id) ? { ...candidate, isRequested: true } : candidate,
              ),
          ],
          truncated: users.rawCount >= MAX_PAGE_SIZE,
        };
      }),
    );
  });
