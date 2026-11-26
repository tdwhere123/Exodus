import type { ProjectId, ThreadId } from "@exodus/contracts";
import type { BindingId, BotId, ConversationId } from "@exodus/contracts/exodus";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as SourceAuthorization from "../../exodus/authorization/SourceAuthorization.ts";

export interface PullRequestWakeSuppression {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly pullRequestKey: string;
  readonly reason: string;
  readonly suppressedAt: string;
}

export type PullRequestWakeAuthorization =
  | { readonly allowed: true; readonly subject: "native" | "exodus" }
  | { readonly allowed: false; readonly reason: string };

export const readPullRequestWatchBinding = Effect.fn("PullRequestWakeAuthorization.readBinding")(
  function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
    const hasTable = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present
      FROM sqlite_master
      WHERE type = 'table' AND name = 'exodus_execution_bindings'
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    if (hasTable.length === 0) return;
    const [binding] = yield* sql<{
      readonly bindingId: BindingId;
      readonly conversationId: ConversationId;
      readonly status: string;
      readonly projectId: ProjectId | null;
      readonly botId: BotId;
      readonly kind: "bot_main" | "room_member" | "bot_fork" | "ephemeral_worker";
      readonly lifecycle: string | null;
      readonly deletionBarrierAt: string | null;
    }>`
      SELECT b.binding_id AS bindingId, b.conversation_id AS conversationId, b.status,
        b.project_id AS projectId, b.bot_id AS botId, b.kind, bot.lifecycle,
        bot.deletion_barrier_at AS deletionBarrierAt
      FROM exodus_execution_bindings AS b
      LEFT JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
      WHERE b.thread_id = ${threadId}
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    return binding;
  },
);

const checkSqlBindingStatus = Effect.fn("PullRequestWakeAuthorization.checkSqlBindingStatus")(
  function* (sql: SqlClient.SqlClient, threadId: ThreadId, projectId: ProjectId) {
    const binding = yield* readPullRequestWatchBinding(sql, threadId);
    if (binding === undefined) return { allowed: true, subject: "native" } as const;
    if (binding.status !== "valid")
      return { allowed: false, reason: "binding_invalidated" } as const;
    if (binding.lifecycle !== "active" || binding.deletionBarrierAt !== null)
      return { allowed: false, reason: "bot_not_active" } as const;
    if (binding.projectId !== null) {
      if (binding.projectId !== projectId)
        return { allowed: false, reason: "source_scope_denied" } as const;
      const [grant] = yield* sql<{ readonly status: string }>`
        SELECT status
        FROM exodus_bot_project_grants
        WHERE bot_id = ${binding.botId} AND project_id = ${projectId}
        LIMIT 1
      `.pipe(NodeSqliteClient.readOnly);
      if (grant === undefined) return { allowed: false, reason: "project_grant_missing" } as const;
      if (grant.status !== "active")
        return { allowed: false, reason: "project_grant_revoked" } as const;
    }
    return { allowed: true, subject: "exodus" } as const;
  },
);

const isUnimplementedMockDefect = (cause: Cause.Cause<unknown>) => {
  const squashed = Cause.squash(cause);
  return (
    Cause.hasDies(cause) &&
    squashed instanceof Error &&
    /unimplemented|not implemented/iu.test(squashed.message)
  );
};

const checkToolAuthorization = Effect.fn("PullRequestWakeAuthorization.checkToolAuthorization")(
  function* (
    authorization: SourceAuthorization.SourceAuthorization["Service"],
    threadId: ThreadId,
    projectId: ProjectId,
    fallback: () => Effect.Effect<PullRequestWakeAuthorization>,
  ): Effect.fn.Return<PullRequestWakeAuthorization> {
    const exit = yield* Effect.exit(
      authorization.authorizeThreadOrProjectTool(threadId, { threadId, projectId }),
    );
    if (Exit.isFailure(exit)) {
      if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.interrupt;
      return isUnimplementedMockDefect(exit.cause)
        ? yield* fallback()
        : { allowed: false, reason: "authorization_fault" };
    }
    return exit.value.decision === "allow"
      ? { allowed: true, subject: exit.value.subject }
      : { allowed: false, reason: exit.value.reason };
  },
);

/**
 * Re-verifies live binding validity, active Bot lifecycle, and active project grant
 * before waking an Exodus-bound thread. Native threads without bindings stay allowed.
 */
export const authorizePullRequestWake = Effect.fn("PullRequestWakeAuthorization.authorizeWake")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly authorization: SourceAuthorization.SourceAuthorization["Service"] | undefined;
    readonly sql: SqlClient.SqlClient | undefined;
  }): Effect.fn.Return<PullRequestWakeAuthorization> {
    const { threadId, projectId, authorization, sql } = input;
    const sqlFallback = (): Effect.Effect<PullRequestWakeAuthorization> =>
      sql === undefined
        ? Effect.succeed({ allowed: true, subject: "native" })
        : checkSqlBindingStatus(sql, threadId, projectId).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("pull request wake SQL authorization check failed", {
                    threadId,
                    cause,
                  }).pipe(
                    Effect.as<PullRequestWakeAuthorization>({
                      allowed: false,
                      reason: "authorization_fault",
                    }),
                  ),
            ),
          );

    if (authorization === undefined) return yield* sqlFallback();

    const callerExit = yield* Effect.exit(authorization.readLiveCallerByThread(threadId));
    if (Exit.isFailure(callerExit)) {
      if (Cause.hasInterruptsOnly(callerExit.cause)) return yield* Effect.interrupt;
      return isUnimplementedMockDefect(callerExit.cause)
        ? yield* sqlFallback()
        : { allowed: false, reason: "authorization_fault" };
    }

    const liveCaller = callerExit.value;
    if (liveCaller !== undefined) {
      if (liveCaller.projectId === null) {
        return yield* checkToolAuthorization(authorization, threadId, projectId, sqlFallback);
      }
      if (liveCaller.projectId !== projectId)
        return { allowed: false, reason: "source_scope_denied" };
      const grantExit = yield* Effect.exit(
        authorization.authorizeProjectAccess(liveCaller, projectId),
      );
      if (Exit.isFailure(grantExit)) {
        if (Cause.hasInterruptsOnly(grantExit.cause)) return yield* Effect.interrupt;
        return isUnimplementedMockDefect(grantExit.cause)
          ? yield* sqlFallback()
          : { allowed: false, reason: "authorization_fault" };
      }
      return grantExit.value.decision === "allow"
        ? { allowed: true, subject: "exodus" }
        : { allowed: false, reason: grantExit.value.reason };
    }

    if (sql !== undefined) return yield* sqlFallback();
    return yield* checkToolAuthorization(authorization, threadId, projectId, () =>
      Effect.succeed({ allowed: true, subject: "native" }),
    );
  },
);

export const verifyAndRecordWakeAuthorization = Effect.fn(
  "PullRequestWakeAuthorization.verifyAndRecord",
)(function* (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly pullRequestKey: string;
  readonly authorization: SourceAuthorization.SourceAuthorization["Service"] | undefined;
  readonly sql: SqlClient.SqlClient | undefined;
  readonly onSuppressed?: (suppression: PullRequestWakeSuppression) => Effect.Effect<void>;
}): Effect.fn.Return<PullRequestWakeAuthorization> {
  const decision = yield* authorizePullRequestWake({
    threadId: input.threadId,
    projectId: input.projectId,
    authorization: input.authorization,
    sql: input.sql,
  });
  if (decision.allowed) return decision;
  const suppressedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.logWarning("pull request watch wake suppressed", {
    threadId: input.threadId,
    projectId: input.projectId,
    pullRequestKey: input.pullRequestKey,
    reason: decision.reason,
  });
  if (input.onSuppressed !== undefined) {
    yield* input.onSuppressed({
      threadId: input.threadId,
      projectId: input.projectId,
      pullRequestKey: input.pullRequestKey,
      reason: decision.reason,
      suppressedAt,
    });
  }
  return decision;
});
