import {
  canEditPullRequestComment,
  canResolvePullRequestThread,
} from "@exodus/client-runtime/workspace/source-control/pull-request/editing";
import {
  pullRequestConversationThreads,
  type PullRequestActivity as Activity,
  type PullRequestComment,
  type PullRequestConversationThread,
  type PullRequestDetail,
} from "@exodus/contracts/workspace";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { formatEnvironmentQueryError } from "~/rpc/environmentQuery";
import { pullRequestEnvironment as pr } from "~/environments/workspace/pullRequests";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Button } from "~/ui/primitives/button";
import { WorkbenchMessageForm, WorkbenchReactions } from "../WorkbenchControls";
import type { PullRequestWorkbenchContext } from "./pullRequestWorkbenchModel";

type ActivityContext = PullRequestWorkbenchContext & { readonly detail: PullRequestDetail };

function ActivityComment({
  comment,
  context,
}: {
  readonly comment: Pick<
    PullRequestComment,
    "id" | "body" | "author" | "kind" | "canEdit" | "reactions"
  >;
  readonly context: ActivityContext;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const update = useAtomCommand(pr.updateComment, { reportFailure: false });
  const react = useAtomCommand(pr.setReaction, { reportFailure: false });
  const { target, detail, canWrite, disabled, mutate } = context;
  const { id, kind } = comment;
  const canEdit = canWrite && canEditPullRequestComment(detail, comment);

  return (
    <article data-slot="issue-comment-card">
      <header data-slot="issue-comment-header">
        <span>{comment.author?.name ?? comment.author?.login ?? gt("Unknown author")}</span>
        {canEdit && !editing && (
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setEditing(true)}>
            <T>Edit comment</T>
          </Button>
        )}
      </header>
      {editing && canEdit && kind !== "review" ? (
        <WorkbenchMessageForm
          label={gt("Save comment")}
          initialBody={comment.body}
          disabled={disabled}
          onCancel={() => setEditing(false)}
          onSubmit={async (body) => {
            const saved = await mutate(() =>
              update({ ...target, input: { ...target.input, commentId: id, kind, body } }),
            );
            if (saved) setEditing(false);
            return saved;
          }}
        />
      ) : (
        <p className="whitespace-pre-wrap">{comment.body}</p>
      )}
      {detail.capabilities.reactions && kind !== "review" && (
        <WorkbenchReactions
          reactions={comment.reactions}
          disabled={disabled}
          onToggle={
            canWrite
              ? (content, reacted) =>
                  void mutate(() =>
                    react({
                      ...target,
                      input: { ...target.input, subjectId: id, content, reacted },
                    }),
                  )
              : undefined
          }
        />
      )}
    </article>
  );
}

function ReviewThread({
  thread,
  context,
  readVersion,
}: {
  readonly thread: PullRequestConversationThread;
  readonly context: ActivityContext;
  readonly readVersion: number;
}) {
  const gt = useGT();
  const load = useAtomCommand(pr.threadComments, { reportFailure: false });
  const reply = useAtomCommand(pr.replyToThread, { reportFailure: false });
  const resolve = useAtomCommand(pr.setThreadResolution, { reportFailure: false });
  const [heldPage, setPage] = useState<{
    readonly readVersion: number;
    readonly comments: typeof thread.comments;
    readonly cursor: string | null;
  } | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { target, detail, canWrite, disabled, mutate } = context;
  const page = heldPage?.readVersion === readVersion ? heldPage : null;
  const cursor = page === null ? thread.nextCommentsCursor : page.cursor;
  const comments = [...thread.comments, ...(page?.comments ?? [])];
  const input = { ...target.input, threadId: thread.id };
  return (
    <details className="flex flex-col gap-2">
      <summary className="cursor-pointer">
        {thread.path === null
          ? gt("Review discussion")
          : thread.line === null
            ? thread.path
            : `${thread.path}:${thread.line}`}
        {thread.isResolved && (
          <span>
            {" "}
            · <T>Resolved</T>
          </span>
        )}
        {thread.isOutdated && (
          <span>
            {" "}
            · <T>Outdated</T>
          </span>
        )}
      </summary>
      {comments.map((comment) => (
        <ActivityComment
          key={comment.id}
          comment={{ ...comment, kind: "review-comment" }}
          context={context}
        />
      ))}
      {pageError && <p role="alert">{pageError}</p>}
      {cursor && (
        <Button
          size="xs"
          variant="ghost"
          disabled={loading || disabled}
          onClick={async () => {
            setLoading(true);
            setPageError(null);
            return withUiCleanup(
              async () => {
                const result = await load({ ...target, input: { ...input, cursor } });
                if (result._tag === "Failure")
                  setPageError(formatEnvironmentQueryError(result.cause));
                if (AsyncResult.isSuccess(result)) {
                  const seen = new Set(comments.map((comment) => comment.id));
                  setPage({
                    readVersion,
                    comments: [
                      ...(page?.comments ?? []),
                      ...result.value.comments.filter((comment) => !seen.has(comment.id)),
                    ],
                    cursor: result.value.nextCursor,
                  });
                }
              },
              () => {
                setLoading(false);
              },
            );
          }}
        >
          {loading ? <T>Loading…</T> : <T>Load more replies</T>}
        </Button>
      )}
      {canWrite &&
        detail.capabilities.review.resolve &&
        canResolvePullRequestThread(detail, thread) && (
          <Button
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              void mutate(() =>
                resolve({
                  ...target,
                  input: { ...input, resolved: !thread.isResolved },
                }),
              )
            }
          >
            {thread.isResolved ? <T>Reopen discussion</T> : <T>Resolve discussion</T>}
          </Button>
        )}
      {canWrite && detail.capabilities.review.reply && detail.viewerPermissions.comment && (
        <WorkbenchMessageForm
          label={gt("Reply")}
          disabled={disabled}
          onSubmit={(body) => mutate(() => reply({ ...target, input: { ...input, body } }))}
        />
      )}
    </details>
  );
}

export function PullRequestActivity({
  activity,
  context,
  readVersion,
}: {
  readonly activity: Activity;
  readonly context: ActivityContext;
  readonly readVersion: number;
}) {
  const gt = useGT();
  const comment = useAtomCommand(pr.comment, { reportFailure: false });
  const react = useAtomCommand(pr.setReaction, { reportFailure: false });
  const { target, detail, canWrite, disabled, mutate } = context;
  return (
    <div className="flex flex-col gap-3">
      {detail.capabilities.reactions && (
        <WorkbenchReactions
          reactions={activity.reactions}
          disabled={disabled}
          onToggle={
            canWrite
              ? (content, reacted) =>
                  void mutate(() =>
                    react({ ...target, input: { ...target.input, content, reacted } }),
                  )
              : undefined
          }
        />
      )}
      {activity.commits.map((commit) => (
        <p key={commit.oid}>
          <code>{commit.oid.slice(0, 8)}</code> {commit.messageHeadline}
        </p>
      ))}
      {activity.comments.map((entry) => (
        <ActivityComment key={entry.id} comment={entry} context={context} />
      ))}
      {pullRequestConversationThreads(activity).map((thread) => (
        <ReviewThread key={thread.id} thread={thread} context={context} readVersion={readVersion} />
      ))}
      {(activity.commentsTruncated || activity.reviewThreadsTruncated) && (
        <p role="status">
          <T>The forge returned partial activity.</T>
        </p>
      )}
      {activity.commentCount === 0 &&
        activity.reviewThreads.length === 0 &&
        (activity.overviewThreads?.length ?? 0) === 0 && (
          <p>
            <T>No discussion yet.</T>
          </p>
        )}
      {canWrite && detail.capabilities.comment && detail.viewerPermissions.comment && (
        <WorkbenchMessageForm
          label={gt("Post comment")}
          disabled={disabled}
          onSubmit={(body) =>
            mutate(() => comment({ ...target, input: { ...target.input, body } }))
          }
        />
      )}
    </div>
  );
}
