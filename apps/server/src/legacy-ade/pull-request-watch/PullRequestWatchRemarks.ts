import type {
  PullRequestActivity,
  PullRequestComment,
  PullRequestRef,
  PullRequestThreadCommentsResult,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import type { PullRequestError } from "../../workspace/source-control/pull-request/core/pullRequestTypes.ts";
import { setBoundedMap } from "../../workspace/source-control/pull-request/observation/PullRequestSharedReadCache.ts";

export interface WatchThreadTailCacheEntry {
  readonly fetchedAt: number;
  readonly visibleThrough: number;
  readonly tails: ReadonlyMap<
    string,
    { readonly count: number; readonly comments: ReadonlyArray<PullRequestComment> }
  >;
}

/**
 * Fetches paginated review-thread tails and returns sorted PR remarks,
 * invalidating partial tails on failure so watermarks never skip unseen comments.
 */
export const readPullRequestRemarks = Effect.fn("PullRequestWatchRemarks.readRemarks")(
  function* (input: {
    readonly key: string;
    readonly reference: PullRequestRef | null;
    readonly activity: PullRequestActivity;
    readonly now: number;
    readonly rereadMs: number;
    readonly threadTails: Map<string, WatchThreadTailCacheEntry>;
    readonly maxGroups: number;
    readonly readThreadComments: (
      input: {
        readonly threadId: string;
        readonly cursor: string;
      } & PullRequestRef,
    ) => Effect.Effect<PullRequestThreadCommentsResult, PullRequestError>;
  }) {
    const { key, reference, activity, now, rereadMs, threadTails, maxGroups, readThreadComments } =
      input;
    // Comment cursors cannot account for missing threads. Only finish a truncated read
    // when the host confirms that every thread was listed.
    if (activity.commentsTruncated && activity.reviewThreadsTruncated !== false) return null;

    const visibleThrough = activity.comments.reduce(
      (latest, comment) => Math.max(latest, Date.parse(comment.editedAt ?? comment.createdAt)),
      0,
    );
    const paginated = activity.reviewThreads.filter((thread) => thread.nextCommentsCursor != null);
    if (paginated.length > 0 && reference === null) return null;
    const cached = threadTails.get(key);
    const reuse =
      cached !== undefined &&
      now - cached.fetchedAt < rereadMs &&
      cached.visibleThrough === visibleThrough &&
      cached.tails.size === paginated.length &&
      paginated.every(
        (thread) => cached.tails.get(thread.id)?.count === (thread.commentCount ?? 0),
      );
    const tails = new Map<string, { count: number; comments: ReadonlyArray<PullRequestComment> }>();
    const remarks = [...activity.comments];
    for (const thread of paginated) {
      let cursor = thread.nextCommentsCursor ?? null;
      const count = thread.commentCount ?? 0;
      let tail = reuse ? cached.tails.get(thread.id) : undefined;
      if (tail === undefined) {
        const comments = new Map<string, PullRequestComment>();
        const cursors = new Set<string>();
        let hidden = 0;
        while (cursor !== null) {
          if (cursors.has(cursor)) return null;
          cursors.add(cursor);
          const page: PullRequestThreadCommentsResult = yield* readThreadComments({
            ...reference!,
            threadId: thread.id,
            cursor,
          });
          for (const comment of page.comments) {
            comments.set(comment.id, {
              ...comment,
              kind: "review-comment",
              path: thread.path,
              reviewState: null,
            });
          }
          hidden += page.hiddenCount ?? 0;
          cursor = page.nextCursor;
        }
        if (thread.comments.length + comments.size + hidden < count) return null;
        tail = { count, comments: [...comments.values()] };
      }
      tails.set(thread.id, tail);
      remarks.push(...tail.comments);
    }
    setBoundedMap(
      threadTails,
      key,
      { fetchedAt: reuse ? cached.fetchedAt : now, visibleThrough, tails },
      maxGroups,
    );
    return remarks.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  },
  Effect.catch((error) =>
    Effect.logWarning("pull request watch comment pagination failed", { error }).pipe(
      Effect.as(null),
    ),
  ),
  (effect, input) =>
    effect.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isFailure(exit) || exit.value === null) input.threadTails.delete(input.key);
        }),
      ),
    ),
);
