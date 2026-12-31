import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { resolveTarget, type ResolvedTarget } from "../core/pullRequestTarget.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../../forge/threadPullRequests.ts";
import { listCursors, readCursors } from "./pagination.ts";
import {
  CHILD_PULL_REQUEST_REPORT_NEXT,
  PullRequestForgeError,
  PullRequestGuideFailedError,
  PullRequestLinkFailedError,
  PullRequestListFailedError,
  PullRequestNothingToDoError,
  PullRequestProjectNotFoundError,
  PullRequestUnlinkFailedError,
} from "./pullRequestMcpErrors.ts";
import { listThreadPullRequests } from "./pullRequestMcpFormat.ts";

function mutationOutcome(
  identity: { readonly number?: number; readonly url?: string },
  completedSteps: ReadonlyArray<string>,
  detail: string,
) {
  const pullRequest = {
    ...(identity.number === undefined ? {} : { number: identity.number }),
    ...(identity.url === undefined ? {} : { url: identity.url }),
  };
  const target =
    identity.url ?? (identity.number === undefined ? undefined : `PR #${identity.number}`);
  return {
    ...(target === undefined ? {} : { pullRequest }),
    completedSteps: [...completedSteps],
    detail: `${detail} Completed${target === undefined ? "" : ` on ${target}`}: ${completedSteps.join(", ")}.`,
  };
}
import type {
  LinkPullRequestsInput,
  ListThreadPullRequestsInput,
  PullRequestCiLogsInput,
  PullRequestCiRerunInput,
  PullRequestCreateInput,
  PullRequestListInput,
  PullRequestMergeInput,
  PullRequestReadInput,
  PullRequestReadSection,
  PullRequestRespondInput,
  PullRequestReviewInput,
  PullRequestTargetInput,
  PullRequestUpdateInput,
  UnlinkPullRequestsInput,
  WritePullRequestGuidesInput,
} from "./pullRequestMcpTypes.ts";
import { makePullRequestMcpSession } from "./pullRequestMcpSession.ts";

const make = Effect.gen(function* () {
  const {
    writeThreadLink,
    reviewGuides,
    pullRequests,
    git,
    commandId,
    requireThread,
    projectOf,
    authorizeRepository,
    dispatchFailure,
    locateAll,
    guideReference,
    guideFailureDetail,
    forgeFailure,
    stackMergeScope,
    reviewerNamed,
    reviewComments,
    locate,
    identityOf,
    readSections,
    linkToThread,
  } = yield* makePullRequestMcpSession;

  return {
    link_pull_request: Effect.fn("PullRequestMcpService.link_pull_request")(function* (
      input: PullRequestTargetInput,
    ) {
      const thread = yield* requireThread(PullRequestLinkFailedError, input.threadId);
      const next =
        thread.lineage.relationshipToParent === "subagent"
          ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
          : {};
      const project = yield* projectOf(thread, PullRequestLinkFailedError);
      const target = yield* resolveTarget(input, project);
      yield* authorizeRepository(target, project);
      const existing = threadPullRequestsOf(thread).find((link) =>
        threadPullRequestKeysEqual(link, target),
      );
      if (existing && existing.source !== "stack-dismissed")
        return { ...target, alreadyLinked: true, ...next };
      const alreadyLinked = yield* writeThreadLink({
        type: "thread.pull-request.link",
        commandId: yield* commandId("mcp-pr-link", thread.id),
        threadId: thread.id,
        host: target.host,
        repository: target.repository,
        number: target.number,
        url: target.url,
        source: "agent",
      }).pipe(
        Effect.as(false),

        Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)),
      );
      return { ...target, alreadyLinked, ...next };
    }),
    link_pull_requests: Effect.fn("PullRequestMcpService.link_pull_requests")(function* (
      input: LinkPullRequestsInput,
    ) {
      const thread = yield* requireThread(PullRequestLinkFailedError, input.threadId);
      const targets: Array<ResolvedTarget> = [];
      const invalidUrls: Array<string> = [];
      for (const url of input.urls) {
        const target = yield* resolveTarget({ url }, undefined).pipe(Effect.option);
        if (Option.isNone(target)) invalidUrls.push(url);
        else if (!targets.some((seen) => threadPullRequestKeysEqual(seen, target.value))) {
          yield* authorizeRepository(target.value);
          targets.push(target.value);
        }
      }
      const links = threadPullRequestsOf(thread);
      const isLinked = (target: ResolvedTarget) =>
        links.some(
          (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
        );
      const fresh = targets.filter((target) => !isLinked(target));
      const alreadyLinked = targets.filter(isLinked);
      const completed: string[] = [];
      yield* Effect.forEach(fresh, (target) =>
        Effect.gen(function* () {
          yield* writeThreadLink({
            type: "thread.pull-request.link",
            commandId: yield* commandId("mcp-pr-link", thread.id),
            threadId: thread.id,
            host: target.host,
            repository: target.repository,
            number: target.number,
            url: target.url,
            source: "agent",
          });
          completed.push(`linked ${target.url}`);
        }).pipe(
          Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)),
          Effect.mapError((error) =>
            completed.length === 0
              ? error
              : new PullRequestLinkFailedError({
                  cause: error,
                  ...mutationOutcome(target, completed, error.message),
                }),
          ),
        ),
      );
      const byRepository = (prs: ReadonlyArray<ResolvedTarget>) =>
        [...Map.groupBy(prs, (pr) => `${pr.host}/${pr.repository}`).values()].map((group) => ({
          host: group[0]!.host,
          repository: group[0]!.repository,
          numbers: group.map((pr) => pr.number),
        }));
      return {
        linked: byRepository(fresh),
        alreadyLinked: byRepository(alreadyLinked),
        linkedCount: targets.length,
        ...(invalidUrls.length > 0 ? { invalidUrls } : {}),
        ...(thread.lineage.relationshipToParent === "subagent"
          ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
          : {}),
      };
    }),
    unlink_pull_request: Effect.fn("PullRequestMcpService.unlink_pull_request")(function* (
      input: PullRequestTargetInput,
    ) {
      const thread = yield* requireThread(PullRequestUnlinkFailedError, input.threadId);
      const project = yield* projectOf(thread, PullRequestUnlinkFailedError);
      const target = yield* resolveTarget(input, project);
      if (
        !threadPullRequestsOf(thread).some(
          (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
        )
      )
        return {
          host: target.host,
          repository: target.repository,
          number: target.number,
          wasLinked: false,
        };
      const wasLinked = yield* writeThreadLink({
        type: "thread.pull-request.unlink",
        commandId: yield* commandId("mcp-pr-unlink", thread.id),
        threadId: thread.id,
        host: target.host,
        repository: target.repository,
        number: target.number,
      }).pipe(
        Effect.as(true),

        Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError)),
      );
      return {
        host: target.host,
        repository: target.repository,
        number: target.number,
        wasLinked,
      };
    }),
    unlink_pull_requests: Effect.fn("PullRequestMcpService.unlink_pull_requests")(function* (
      input: UnlinkPullRequestsInput,
    ) {
      const thread = yield* requireThread(PullRequestUnlinkFailedError, input.threadId);
      const visible = visibleThreadPullRequests(threadPullRequestsOf(thread));
      const matching = visible.flatMap((link) => {
        const state = link.snapshot?.state;
        return state !== undefined && input.states.includes(state)
          ? [{ ...normalizeThreadPullRequestKey(link), state }]
          : [];
      });
      const completed: string[] = [];
      yield* Effect.forEach(matching, ({ host, repository, number }) =>
        Effect.gen(function* () {
          yield* writeThreadLink({
            type: "thread.pull-request.unlink",
            commandId: yield* commandId("mcp-pr-unlink", thread.id),
            threadId: thread.id,
            host,
            repository,
            number,
          });
          completed.push(`unlinked ${host}/${repository}#${number}`);
        }).pipe(
          Effect.catchCause(dispatchFailure(PullRequestUnlinkFailedError)),
          Effect.mapError((error) =>
            completed.length === 0
              ? error
              : new PullRequestUnlinkFailedError({
                  cause: error,
                  ...mutationOutcome({ number }, completed, error.message),
                }),
          ),
        ),
      );
      // Numbers grouped by repository and state keep a large batch's result small.
      const groups = Map.groupBy(matching, (pr) => `${pr.host}/${pr.repository}/${pr.state}`);
      return {
        unlinked: [...groups.values()].map((prs) => ({
          host: prs[0]!.host,
          repository: prs[0]!.repository,
          state: prs[0]!.state,
          numbers: prs.map((pr) => pr.number),
        })),
        unlinkedCount: matching.length,
        remaining: visible.length - matching.length,
      };
    }),
    list_thread_pull_requests: Effect.fn("PullRequestMcpService.list_thread_pull_requests")(
      function* (input: ListThreadPullRequestsInput) {
        const thread = yield* requireThread(PullRequestListFailedError, input.threadId);
        return listThreadPullRequests(thread, input.cursor, input.states);
      },
    ),
    write_pull_request_guides: Effect.fn("PullRequestMcpService.write_pull_request_guides")(
      function* (input: WritePullRequestGuidesInput) {
        const located = yield* locateAll(input.pullRequests);
        const guides = yield* Effect.forEach(
          located,
          (entry) =>
            Effect.gen(function* () {
              if (entry.target === null) {
                return {
                  host: entry.input.host ?? "",
                  repository: entry.input.repository ?? "",
                  number: entry.input.number ?? 0,
                  url: entry.input.url ?? "",
                  outcome: "failed" as const,
                  detail: entry.failure,
                };
              }
              const identity = {
                host: entry.target.host,
                repository: entry.target.repository,
                number: entry.target.number,
                url: entry.target.url,
              };
              if (entry.project === undefined) {
                return {
                  ...identity,
                  outcome: "failed" as const,
                  detail: new PullRequestProjectNotFoundError({
                    repository: entry.target.repository,
                  }).message,
                };
              }
              return yield* reviewGuides.generate(guideReference(entry.project, entry.target)).pipe(
                Effect.map((result) => ({
                  ...identity,
                  outcome: result.started ? ("started" as const) : ("running" as const),
                  detail: null,
                })),
                Effect.catch((error) =>
                  Effect.succeed({
                    ...identity,
                    outcome: "failed" as const,
                    detail: guideFailureDetail(error),
                  }),
                ),
              );
            }),
          { concurrency: 4 },
        );
        return { guides };
      },
    ),
    read_pull_request_guide: Effect.fn("PullRequestMcpService.read_pull_request_guide")(function* (
      input: PullRequestTargetInput,
    ) {
      const [entry] = yield* locateAll([input]);
      if (entry !== undefined && entry.target === null) {
        return yield* new PullRequestGuideFailedError({ detail: entry.failure ?? "" });
      }
      // Hosts readable without a checkout (GitHub, Bitbucket, Forgejo) are read through the
      // caller's project; PullRequestService decides whether the host allows that.
      const project = entry?.project ?? entry?.callerProject;
      if (entry === undefined || entry.target === null || project === undefined) {
        return yield* new PullRequestProjectNotFoundError({
          repository: entry?.target.repository ?? input.repository ?? "",
        });
      }
      const target = entry.target;
      const result = yield* reviewGuides.get(guideReference(project, target)).pipe(
        Effect.mapError((error) =>
          entry.project === undefined &&
          error._tag === "PullRequestUnavailableError" &&
          (error.reason === "provider-unsupported" || error.reason === "repository-without-project")
            ? new PullRequestProjectNotFoundError({ repository: target.repository })
            : new PullRequestGuideFailedError({
                detail: guideFailureDetail(error),
                cause: error,
              }),
        ),
      );
      return {
        host: entry.target.host,
        repository: entry.target.repository,
        number: entry.target.number,
        url: entry.target.url,
        guide: result.guide,
        run: result.run,
        currentHeadSha: result.currentHeadSha,
        stale:
          result.guide !== null &&
          result.currentHeadSha !== null &&
          result.guide.headSha !== result.currentHeadSha,
      };
    }),
    pull_request_read: Effect.fn("PullRequestMcpService.pull_request_read")(function* (
      input: PullRequestReadInput,
    ) {
      const cursor =
        input.cursor === undefined ? undefined : yield* readCursors.decode(input.cursor);
      const { target, ref } = yield* locate(input);
      // A cursor continues the one section it came from, with that read's options.
      const sections: ReadonlyArray<PullRequestReadSection> =
        cursor === undefined
          ? (input.include ?? [])
          : "diff" in cursor
            ? ["diff"]
            : [
                ...(cursor.threads === null ? [] : (["threads"] as const)),
                ...(cursor.comments === null ? [] : (["comments"] as const)),
              ];
      const includeResolved =
        cursor !== undefined && "includeResolved" in cursor
          ? cursor.includeResolved
          : input.includeResolved === true;
      return {
        ...identityOf(target),
        ...(yield* readSections(ref, sections, includeResolved, cursor)),
      };
    }),
    pull_request_list: Effect.fn("PullRequestMcpService.pull_request_list")(function* (
      input: PullRequestListInput,
    ) {
      const thread = yield* requireThread(PullRequestForgeError, undefined);
      const listed = yield* pullRequests
        .list({
          ...(thread.projectId === null ? {} : { projectId: thread.projectId }),
          state: input.state ?? "open",
          involvement: input.involvement ?? "all",
          limit: input.limit ?? 30,
          ...(input.query === undefined ? {} : { query: input.query }),
          ...(input.cursor === undefined
            ? {}
            : { cursors: yield* listCursors.decode(input.cursor) }),
        })
        .pipe(Effect.mapError(forgeFailure));
      const failure = listed.errors[0];
      if (listed.entries.length === 0 && failure !== undefined) {
        return yield* new PullRequestForgeError({ detail: failure.message });
      }
      return {
        pullRequests: listed.entries.map((entry) => ({
          number: entry.number,
          title: entry.title,
          url: entry.url,
          author: entry.author?.login ?? null,
          headBranch: entry.headBranch,
          baseBranch: entry.baseBranch,
          state: entry.state,
          isDraft: entry.isDraft,
          reviewDecision: entry.reviewDecision ?? null,
          checksState: entry.checksState ?? null,
          updatedAt: entry.updatedAt,
        })),
        truncated: listed.truncated,
        nextCursor:
          Object.keys(listed.nextCursors).length === 0
            ? null
            : listCursors.encode(listed.nextCursors),
      };
    }),
    pull_request_create: Effect.fn("PullRequestMcpService.pull_request_create")(function* (
      input: PullRequestCreateInput,
    ) {
      const thread = yield* requireThread(PullRequestForgeError, undefined);
      const project = yield* projectOf(thread, PullRequestForgeError);
      if (project === undefined) {
        return yield* new PullRequestProjectNotFoundError({ repository: "" });
      }
      const created = yield* git
        .createPullRequest({
          cwd: thread.worktreePath ?? project.workspaceRoot,
          projectId: project.id,
          title: input.title,
          body: input.body,
          baseBranch: input.base,
          draft: input.draft,
          private: input.private,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "GitManagerError" && error.completedSteps !== undefined
              ? new PullRequestForgeError({
                  ...mutationOutcome(error.pullRequest ?? {}, error.completedSteps, error.message),
                  cause: error,
                })
              : forgeFailure(error),
          ),
        );
      const completed = created.completedSteps ?? [created.status];
      const afterCreation = (error: { readonly message: string }) =>
        new PullRequestForgeError(mutationOutcome(created, completed, error.message));
      if (created.url === undefined) {
        return yield* afterCreation({
          message:
            "The host accepted the PR but does not list it yet. Find it with pull_request_list.",
        });
      }
      const target = yield* resolveTarget({ url: created.url }, project).pipe(
        Effect.mapError(afterCreation),
      );
      yield* linkToThread(thread, target).pipe(Effect.mapError(afterCreation));
      return {
        ...identityOf(target),
        created: created.status === "created",
        ...(thread.lineage.relationshipToParent === "subagent"
          ? { next: CHILD_PULL_REQUEST_REPORT_NEXT }
          : {}),
      };
    }),
    pull_request_update: Effect.fn("PullRequestMcpService.pull_request_update")(function* (
      input: PullRequestUpdateInput,
    ) {
      if (
        input.title === undefined &&
        input.body === undefined &&
        input.ready === undefined &&
        input.state === undefined &&
        input.addLabels === undefined &&
        input.removeLabels === undefined &&
        input.requestReviewers === undefined
      ) {
        return yield* new PullRequestNothingToDoError({
          detail: "Pass title, body, ready, state, addLabels, removeLabels, or requestReviewers.",
        });
      }
      const { target, ref } = yield* locate(input);
      const completed: string[] = [];
      const onFailure = (error: { readonly message: string }) =>
        completed.length === 0
          ? forgeFailure(error)
          : new PullRequestForgeError(mutationOutcome(target, completed, error.message));
      if (input.title !== undefined || input.body !== undefined) {
        yield* pullRequests
          .update({
            ...ref,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.body === undefined ? {} : { body: input.body }),
          })
          .pipe(Effect.mapError(onFailure));
        completed.push("updated details");
      }
      for (const [labels, applied] of [
        [input.addLabels, true],
        [input.removeLabels, false],
      ] as const) {
        if (labels !== undefined) {
          yield* pullRequests
            .setLabels({ ...ref, labels, applied })
            .pipe(Effect.mapError(onFailure));
          completed.push(applied ? "added labels" : "removed labels");
        }
      }
      if (input.requestReviewers !== undefined) {
        const reviewers = yield* Effect.forEach(input.requestReviewers, (name) =>
          reviewerNamed(ref, name).pipe(Effect.mapError(onFailure)),
        );
        yield* pullRequests
          .requestReviewers({ ...ref, reviewers, requested: true })
          .pipe(Effect.mapError(onFailure));
        completed.push("requested reviewers");
      }
      if (input.ready !== undefined) {
        yield* pullRequests
          .runAction({ ...ref, action: input.ready ? "ready" : "draft" })
          .pipe(Effect.mapError(onFailure));
        completed.push(input.ready ? "marked ready" : "marked draft");
      }
      if (input.state !== undefined) {
        yield* pullRequests
          .runAction({ ...ref, action: input.state === "closed" ? "close" : "reopen" })
          .pipe(Effect.mapError(onFailure));
        completed.push(input.state);
      }
      return identityOf(target);
    }),
    pull_request_respond: Effect.fn("PullRequestMcpService.pull_request_respond")(function* (
      input: PullRequestRespondInput,
    ) {
      if (
        input.body === undefined &&
        (input.reviewThreadId === undefined || input.resolved === undefined)
      ) {
        return yield* new PullRequestNothingToDoError({
          detail: "Pass body, or reviewThreadId with resolved.",
        });
      }
      if (input.reviewThreadId === undefined && input.resolved !== undefined) {
        return yield* new PullRequestNothingToDoError({
          detail: "resolved needs reviewThreadId.",
        });
      }
      const { target, ref } = yield* locate(input);
      const reviewThreadId = input.reviewThreadId;
      if (input.body !== undefined) {
        yield* (
          reviewThreadId === undefined
            ? pullRequests.comment({ ...ref, body: input.body })
            : pullRequests.replyToThread({ ...ref, threadId: reviewThreadId, body: input.body })
        ).pipe(Effect.mapError(forgeFailure));
      }
      if (reviewThreadId !== undefined && input.resolved !== undefined) {
        yield* pullRequests
          .setThreadResolution({ ...ref, threadId: reviewThreadId, resolved: input.resolved })
          .pipe(
            Effect.mapError((error) =>
              input.body === undefined
                ? forgeFailure(error)
                : new PullRequestForgeError(
                    mutationOutcome(
                      target,
                      ["posted reply"],
                      `The reply was posted, but setting resolved failed: ${error.message} Retry without body.`,
                    ),
                  ),
            ),
          );
      }
      return {
        ...identityOf(target),
        replied: input.body !== undefined,
        resolved: input.resolved ?? null,
      };
    }),
    pull_request_review: Effect.fn("PullRequestMcpService.pull_request_review")(function* (
      input: PullRequestReviewInput,
    ) {
      const { target, ref } = yield* locate(input);
      const comments = yield* reviewComments(ref, input.comments ?? []);
      yield* pullRequests
        .submitReview({ ...ref, verdict: input.verdict, body: input.body ?? "", comments })
        .pipe(Effect.mapError(forgeFailure));
      return identityOf(target);
    }),
    pull_request_merge: Effect.fn("PullRequestMcpService.pull_request_merge")(function* (
      input: PullRequestMergeInput,
    ) {
      const { target, ref } = yield* locate(input);
      const stack = input.stack === true ? yield* stackMergeScope(ref, input) : {};
      yield* pullRequests
        .runAction({
          ...ref,
          action: input.auto === true ? "enable-auto-merge" : "merge",
          expectedHeadSha: input.expectedHeadSha,
          ...(input.method === undefined ? {} : { mergeMethod: input.method }),
          ...stack,
        })
        .pipe(Effect.mapError(forgeFailure));
      const after = yield* pullRequests
        .summary({ ...ref, allowStale: false })
        .pipe(
          Effect.mapError(
            (error) =>
              new PullRequestForgeError(
                mutationOutcome(
                  target,
                  [input.auto === true ? "enabled auto-merge" : "merged"],
                  error.message,
                ),
              ),
          ),
        );
      return { ...identityOf(target), state: after.state };
    }),
    ci_logs: Effect.fn("PullRequestMcpService.ci_logs")(function* (input: PullRequestCiLogsInput) {
      const { target, ref } = yield* locate(input);
      const checks = yield* pullRequests
        .checkLogs({
          ...ref,
          tailLines: input.tailLines ?? 200,
          ...(input.check === undefined ? {} : { check: input.check }),
        })
        .pipe(Effect.mapError(forgeFailure));
      return { ...identityOf(target), checks };
    }),
    ci_rerun: Effect.fn("PullRequestMcpService.ci_rerun")(function* (
      input: PullRequestCiRerunInput,
    ) {
      const { target, ref } = yield* locate(input);
      const checks = yield* pullRequests
        .rerunChecks({ ...ref, ...(input.check === undefined ? {} : { check: input.check }) })
        .pipe(Effect.mapError(forgeFailure));
      return { ...identityOf(target), checks };
    }),
  };
});

/**
 * Authorization is bound to each tool invocation, never to the long-lived layer.
 * @effect-expect-leaking McpInvocationContext
 */
export class PullRequestMcpService extends Context.Service<
  PullRequestMcpService,
  Effect.Success<typeof make>
>()("@exodus/server/workspace/source-control/pull-request/toolkit/PullRequestMcpService") {}

export const layer = Layer.effect(PullRequestMcpService, make);
