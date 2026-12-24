import { CommandId, type ThreadId } from "@exodus/contracts/protocol/identity";
import type {
  PullRequestRef,
  PullRequestReviewCommentDraft,
  PullRequestReviewThread,
  OrchestrationProjectShell,
} from "@exodus/contracts/workspace";
import type { ExecutionThreadShell } from "@exodus/contracts/execution";
import * as Cause from "effect/Cause";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { authorizeMcpTarget } from "../../../../access/policy/PolicyEngine.ts";
import * as McpInvocationContext from "../../../../protocol/command/McpInvocationContext.ts";
import * as ProjectService from "../../../project/store/ProjectService.ts";
import { sourceControlDefinitions } from "../../forge/sourceControlDefinitions.ts";
import {
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
} from "../../forge/threadPullRequests.ts";
import * as GitManager from "../../git/workflows/GitManager.ts";
import * as PullRequestService from "../core/PullRequestService.ts";
import { resolveTarget, type ResolvedTarget } from "../core/pullRequestTarget.ts";
import { reviewPositionInPatch } from "../review/pullRequestReviewPosition.ts";
import * as PullRequestReviewGuideService from "../review/PullRequestReviewGuideService.ts";
import { SourceControlThreadPort } from "../../thread/SourceControlThreadPort.ts";
import { readCursors, type ReadCursor } from "./pagination.ts";
import {
  PullRequestBranchHasNoneError,
  PullRequestForgeError,
  PullRequestLinkFailedError,
  PullRequestListFailedError,
  PullRequestProjectNotFoundError,
  PullRequestThreadRequiredError,
  PullRequestUnlinkFailedError,
} from "./pullRequestMcpErrors.ts";
import {
  checksSummary,
  conversationPage,
  projectForPullRequest,
  REVIEW_DIFF_PAGES,
  THREAD_COMMENT_PAGES,
} from "./pullRequestMcpFormat.ts";
import type {
  PullRequestReadSection,
  PullRequestTargetInput,
  ReviewLineComment,
  ThreadPullRequestInput,
} from "./pullRequestMcpTypes.ts";
import { sourceControlThreadNotFound } from "./sourceControlThreadNotFound.ts";

export const makePullRequestMcpSession = Effect.gen(function* () {
  const threadPort = yield* SourceControlThreadPort;
  const writeThreadLink = threadPort.writeThreadLink;
  const getThreadShell = threadPort.getThreadShell;
  const reviewGuides = yield* PullRequestReviewGuideService.PullRequestReviewGuideService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const git = yield* GitManager.GitManager;

  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;

  const commandId = (tag: string, threadId: ThreadId) =>
    random.uuidV4().pipe(
      Effect.orDie,
      Effect.map((uuid) => CommandId.make(`server:${tag}:${threadId}:${uuid}`)),
    );

  const requireThread = Effect.fn("PullRequestMcpService.requireThread")(function* (
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestListFailedError
      | typeof PullRequestForgeError,
    requested: ThreadId | undefined,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const threadId = requested ?? scope.thread?.threadId;
    if (threadId === undefined) {
      return yield* new PullRequestThreadRequiredError();
    }
    const thread = yield* getThreadShell(threadId).pipe(
      Effect.map(Option.fromNullishOr),
      Effect.mapError((cause) => new Failure({ cause })),
    );
    if (Option.isNone(thread) || thread.value.deletedAt !== null) {
      return yield* sourceControlThreadNotFound(
        { getThreadShell },
        scope,
        threadId,
        `Thread ${threadId} was not found.`,
      );
    }
    yield* authorizeMcpTarget(scope, { threadId, projectId: thread.value.projectId });
    return thread.value;
  });

  const projectOf = (
    thread: ExecutionThreadShell,
    Failure:
      | typeof PullRequestLinkFailedError
      | typeof PullRequestUnlinkFailedError
      | typeof PullRequestForgeError,
  ) =>
    (thread.projectId === null ? Effect.succeedNone : projects.getShell(thread.projectId)).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.mapError((cause) => new Failure({ cause })),
    );

  const authorizeRepository = Effect.fn("PullRequestMcpService.authorizeRepository")(function* (
    target: ResolvedTarget,
    preferred?: OrchestrationProjectShell,
  ) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (scope.thread?.execution === undefined) return;
    const known = yield* projects
      .listShells()
      .pipe(Effect.mapError((cause) => new PullRequestListFailedError({ cause })));
    const project = projectForPullRequest(known, target, preferred);
    if (project === undefined)
      return yield* new PullRequestProjectNotFoundError({ repository: target.repository });
    yield* authorizeMcpTarget(scope, { projectId: project.id });
  });

  const dispatchFailure =
    (Failure: typeof PullRequestLinkFailedError | typeof PullRequestUnlinkFailedError) =>
    <E>(
      cause: Cause.Cause<E>,
    ): Effect.Effect<never, PullRequestLinkFailedError | PullRequestUnlinkFailedError> =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause as Cause.Cause<never>)
        : Effect.fail(new Failure({ cause }));

  const locateAll = Effect.fn("PullRequestMcpService.locateAll")(function* (
    targets: ReadonlyArray<Omit<PullRequestTargetInput, "threadId">>,
  ) {
    const scope = yield* McpInvocationContext.requireMcpCapability("pull-requests");
    const callerThread =
      scope.thread === undefined
        ? undefined
        : yield* getThreadShell(scope.thread.threadId).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((shell) => shell ?? undefined),
          );
    const known = yield* projects
      .listShells()
      .pipe(Effect.mapError((cause) => new PullRequestListFailedError({ cause })));
    const callerProject = known.find((project) => project.id === callerThread?.projectId);
    // A pull request named by host and repository builds its URL through the project that holds
    // it, which need not be the caller's.
    const urlProject = (input: PullRequestTargetInput) =>
      input.url === undefined && input.host !== undefined && input.repository !== undefined
        ? (projectForPullRequest(
            known,
            { host: input.host, repository: input.repository },
            callerProject,
          ) ?? callerProject)
        : callerProject;
    return yield* Effect.forEach(targets, (input) =>
      resolveTarget(input, urlProject(input)).pipe(
        Effect.flatMap(
          Effect.fn("PullRequestMcpService.authorizeLocatedProject")(function* (target) {
            const project = projectForPullRequest(known, target, callerProject);
            if (project !== undefined) yield* authorizeMcpTarget(scope, { projectId: project.id });
            else if (scope.thread?.execution !== undefined)
              return yield* new PullRequestProjectNotFoundError({ repository: target.repository });
            return {
              input,
              target,
              project,
              callerProject,
              failure: null,
            };
          }),
        ),
        Effect.catch((error) =>
          Effect.succeed({
            input,
            target: null,
            project: undefined,
            callerProject,
            failure: error.message,
          }),
        ),
      ),
    );
  });

  const guideReference = (
    project: OrchestrationProjectShell,
    target: { readonly host: string; readonly repository: string; readonly number: number },
  ) => ({
    projectId: project.id,
    host: target.host,
    repository: target.repository,
    number: target.number,
  });

  const guideFailureDetail = (error: { readonly message: string }) =>
    "detail" in error && typeof error.detail === "string" ? error.detail : error.message;

  const forgeFailure = (error: { readonly message: string }) =>
    new PullRequestForgeError({ detail: error.message, cause: error });

  // Layers below the target are pinned to the heads read here; the host refuses if any moved.
  // Untraced: this is a local loop over an already-fetched stack, not a service entry.
  const stackMergeScope = Effect.fnUntraced(function* (
    ref: PullRequestRef,
    input: { readonly expectedHeadSha: string; readonly auto?: boolean | undefined },
  ) {
    if (input.auto === true)
      return yield* new PullRequestForgeError({ detail: "A stack merge cannot wait with auto." });
    const stack = yield* pullRequests
      .stack(ref, { bypassCache: true })
      .pipe(Effect.mapError(forgeFailure));
    const end = stack?.layers.findIndex((layer) => layer.number === ref.number) ?? -1;
    if (stack === null || end === -1)
      return yield* new PullRequestForgeError({
        detail: `PR #${ref.number} is not in a stack this host can merge. Merge it without stack.`,
      });
    const expectedStackHeads: Array<{ readonly number: number; readonly headSha: string }> = [];
    for (const layer of stack.layers.slice(0, end + 1)) {
      if (layer.state === "merged") continue;
      const headSha =
        layer.number !== ref.number
          ? layer.headSha
          : layer.headSha !== undefined &&
              PullRequestService.isHeadSha(layer.headSha, input.expectedHeadSha)
            ? layer.headSha
            : input.expectedHeadSha;
      if (headSha === undefined)
        return yield* new PullRequestForgeError({
          detail: `The host did not report PR #${layer.number}'s head, so the stack cannot be pinned. Try again.`,
        });
      expectedStackHeads.push({ number: layer.number, headSha });
    }
    return { stackNumber: stack.number, expectedStackHeads };
  });

  /** A login or org/team, matched to the host's own reviewer id. */
  const reviewerNamed = (ref: PullRequestRef, name: string) =>
    pullRequests.reviewerCandidates({ ...ref, query: name }).pipe(
      Effect.mapError(forgeFailure),
      Effect.flatMap(({ candidates }) => {
        const wanted = name.toLowerCase();
        const match = candidates.find(
          (candidate) =>
            candidate.login.toLowerCase() === wanted || candidate.id.toLowerCase() === wanted,
        );
        return match === undefined
          ? Effect.fail(
              new PullRequestForgeError({
                detail: `No reviewer named ${name} can be requested on this PR.`,
              }),
            )
          : Effect.succeed({ id: match.id, kind: match.kind });
      }),
    );

  /** Line comments placed by the PR's diff, which says whether each line was added, removed, or kept. */
  const reviewComments = Effect.fn("PullRequestMcpService.reviewComments")(function* (
    ref: PullRequestRef,
    comments: ReadonlyArray<ReviewLineComment>,
  ) {
    const placed = new Map<ReviewLineComment, PullRequestReviewCommentDraft>();
    const unplaced = () => comments.filter((comment) => !placed.has(comment));
    let cursor: string | undefined;
    for (let page = 0; page < REVIEW_DIFF_PAGES && unplaced().length > 0; page += 1) {
      const diff = yield* pullRequests
        .diff({ ...ref, ...(cursor === undefined ? {} : { cursor }) })
        .pipe(Effect.mapError(forgeFailure));
      for (const comment of unplaced()) {
        const side = comment.side ?? "new";
        const position = reviewPositionInPatch(diff.patch, comment.path, comment.line, side);
        const start =
          comment.startLine === undefined
            ? undefined
            : reviewPositionInPatch(diff.patch, comment.path, comment.startLine, side);
        if (position === null || start === null) continue;
        placed.set(comment, {
          path: comment.path,
          position,
          ...(start === undefined ? {} : { startPosition: start }),
          body: comment.body,
        });
      }
      if (diff.nextCursor === null) break;
      cursor = diff.nextCursor;
    }
    const missing = unplaced()[0];
    if (missing !== undefined) {
      return yield* new PullRequestForgeError({
        detail: `${missing.path} line ${missing.startLine ?? missing.line} (${missing.side ?? "new"} side) is not in this PR's diff. Comment on a changed line or one shown around it.`,
      });
    }
    return comments.map((comment) => placed.get(comment)!);
  });

  /** The thread's checkout, its project, and the PR the input names (default: the branch's). */
  const locate = Effect.fn("PullRequestMcpService.locate")(function* (
    input: ThreadPullRequestInput,
  ) {
    const thread = yield* requireThread(PullRequestForgeError, undefined);
    const project = yield* projectOf(thread, PullRequestForgeError);
    if (project === undefined) {
      return yield* new PullRequestProjectNotFoundError({ repository: input.repository ?? "" });
    }
    // Status sync sets branchPullRequest later, so a PR this thread just opened counts too,
    // unless it is another branch's.
    const opened =
      thread.branchPullRequest === null || thread.branchPullRequest === undefined
        ? threadPullRequestsOf(thread).findLast(
            (link) =>
              link.source === "created" &&
              (link.snapshot === null || link.snapshot.headBranch === thread.branch),
          )
        : undefined;
    const branchPullRequest = thread.branchPullRequest ?? opened ?? null;
    const branchRepository =
      project.repositoryIdentity == null
        ? undefined
        : (sourceControlDefinitions.repositorySelector(project.repositoryIdentity) ?? undefined);
    const named =
      input.number !== undefined
        ? { number: input.number, repository: input.repository ?? branchRepository }
        : branchPullRequest === null
          ? null
          : { number: branchPullRequest.number, repository: branchPullRequest.repository };
    if (named === null) return yield* new PullRequestBranchHasNoneError();
    const target = yield* resolveTarget(named, project);
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (
      scope.thread?.execution !== undefined &&
      projectForPullRequest([project], target, project) === undefined
    ) {
      return yield* new PullRequestProjectNotFoundError({ repository: target.repository });
    }
    const ref: PullRequestRef = {
      projectId: project.id,
      host: target.host,
      repository: target.repository,
      number: target.number,
    };
    if (input.number === undefined && opened !== undefined && opened.snapshot === null) {
      // Not synced yet, so only the host knows which branch it was opened from.
      const summary = yield* pullRequests.summary(ref).pipe(Effect.mapError(forgeFailure));
      if (summary.headBranch !== thread.branch) return yield* new PullRequestBranchHasNoneError();
    }
    return { thread, project, target, ref };
  });

  const identityOf = (target: ResolvedTarget) => ({
    host: target.host,
    repository: target.repository,
    number: target.number,
    url: target.url,
  });

  /** The thread's comments past its first page, when the host pages them. */
  const restOfThread = Effect.fn("PullRequestMcpService.restOfThread")(function* (
    ref: PullRequestRef,
    thread: PullRequestReviewThread,
  ) {
    const comments: Array<PullRequestReviewThread["comments"][number]> = [];
    let cursor = thread.nextCommentsCursor;
    for (let page = 0; cursor !== undefined && page < THREAD_COMMENT_PAGES; page += 1) {
      const read = yield* pullRequests
        .threadComments({ ...ref, threadId: thread.id, cursor })
        .pipe(Effect.option);
      if (Option.isNone(read)) break;
      comments.push(...read.value.comments);
      cursor = read.value.nextCursor ?? undefined;
    }
    return { comments, moreComments: cursor !== undefined };
  });

  const readSections = Effect.fn("PullRequestMcpService.readSections")(function* (
    ref: PullRequestRef,
    sections: ReadonlyArray<PullRequestReadSection>,
    includeResolved: boolean,
    cursor: ReadCursor | undefined,
  ) {
    const wants = (section: PullRequestReadSection) => sections.includes(section);
    const diffCursor = cursor !== undefined && "diff" in cursor ? cursor.diff : undefined;
    const [detail, activity, diff] = yield* Effect.all(
      [
        // Agents pin merges to this headSha, so it must not come from a stale snapshot.
        pullRequests.detail({ ...ref, allowStale: false }),
        pullRequests.activity(ref),
        wants("diff")
          ? pullRequests
              .diff({ ...ref, ...(diffCursor === undefined ? {} : { cursor: diffCursor }) })
              .pipe(Effect.asSome)
          : Effect.succeedNone,
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.mapError(forgeFailure));
    const wantsThreads = wants("threads");
    const wantsComments = wants("comments");
    const page =
      wantsThreads || wantsComments
        ? Option.some(
            conversationPage(
              activity,
              cursor !== undefined && "threads" in cursor
                ? cursor
                : { threads: wantsThreads ? 0 : null, comments: wantsComments ? 0 : null },
              includeResolved,
            ),
          )
        : Option.none();
    const threadRests = Option.isSome(page)
      ? yield* Effect.forEach(page.value.threads, (thread) => restOfThread(ref, thread), {
          concurrency: 4,
        })
      : [];
    const result = {
      title: detail.title,
      state: detail.state,
      isDraft: detail.isDraft,
      ...(detail.visibility === undefined ? {} : { visibility: detail.visibility }),
      author: detail.author?.login ?? null,
      headBranch: detail.headBranch,
      baseBranch: detail.baseBranch,
      headSha: detail.headSha ?? null,
      mergeability: detail.mergeability,
      behindBy: detail.behindBy ?? null,
      autoMergeEnabled: detail.autoMergeEnabled ?? null,
      checks: checksSummary(detail.checks),
      unresolvedThreads: activity.reviewThreads.filter((thread) => !thread.isResolved).length,
      ...(activity.reviewThreadsTruncated === true
        ? { unresolvedThreadsTruncated: true as const }
        : {}),
      ...(wants("body") ? { body: detail.body } : {}),
      ...(wants("checks") ? { checkRuns: detail.checks } : {}),
      ...(Option.isSome(page)
        ? {
            conversation: {
              ...(wantsThreads
                ? {
                    reviewThreads: page.value.threads.map((thread, index) => ({
                      id: thread.id,
                      path: thread.path,
                      line: thread.line,
                      isResolved: thread.isResolved,
                      isOutdated: thread.isOutdated,
                      comments: [...thread.comments, ...threadRests[index]!.comments].map(
                        (comment) => ({
                          author: comment.author?.login ?? null,
                          body: comment.body,
                          createdAt: comment.createdAt,
                        }),
                      ),
                      moreComments: threadRests[index]!.moreComments,
                    })),
                  }
                : {}),
              ...(wantsComments
                ? {
                    comments: page.value.comments.map((comment) => ({
                      id: comment.id,
                      kind: comment.kind,
                      author: comment.author?.login ?? null,
                      body: comment.body,
                      createdAt: comment.createdAt,
                      path: comment.path,
                      reviewState: comment.reviewState,
                    })),
                  }
                : {}),
              truncated:
                (wantsComments && activity.commentsTruncated) ||
                (wantsThreads && activity.reviewThreadsTruncated === true),
              nextCursor: page.value.next === null ? null : readCursors.encode(page.value.next),
            },
          }
        : {}),
      ...(Option.isSome(diff)
        ? {
            diff: {
              patch: diff.value.patch,
              truncated: diff.value.truncated,
              nextCursor:
                diff.value.nextCursor === null
                  ? null
                  : readCursors.encode({ diff: diff.value.nextCursor }),
            },
          }
        : {}),
    };
    return result;
  });

  const linkToThread = Effect.fn("PullRequestMcpService.linkToThread")(function* (
    thread: ExecutionThreadShell,
    target: ResolvedTarget,
  ) {
    if (
      threadPullRequestsOf(thread).some(
        (link) => link.source !== "stack-dismissed" && threadPullRequestKeysEqual(link, target),
      )
    ) {
      return;
    }
    yield* writeThreadLink({
      type: "thread.pull-request.link",
      commandId: yield* commandId("mcp-pr-create", thread.id),
      threadId: thread.id,
      host: target.host,
      repository: target.repository,
      number: target.number,
      url: target.url,
      source: "created",
    }).pipe(Effect.catchCause(dispatchFailure(PullRequestLinkFailedError)));
  });

  return {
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
  };
});
