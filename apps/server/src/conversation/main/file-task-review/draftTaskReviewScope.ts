import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { DraftTaskReview } from "@exodus/contracts/workspace";
import { normalizeProjectPathForComparison } from "@exodus/shared/path";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { projectGrantAllows } from "../../../access/project-grants/ProjectGrants.ts";
import {
  restrictFileTaskReviewTools,
  sameFileTaskReviewProjectScope,
} from "../../../access/project-grants/fileTaskReviewScope.ts";
import {
  isVerifiedHumanOperatePrincipal,
  type VerifiedHumanPrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { readExecutionSnapshot } from "../../../execution/binding/executionSnapshots.ts";
import { identifyProjectRoot } from "../../../platform/filesystem/projectDirectory.ts";
import {
  type ReviewedExistingWorkspaceWrite,
  WorkspaceFileSystem,
} from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import type { ResourceWriterLease } from "../../../workspace/files/leases/resourceWriterLease.ts";

export const canDecideDraftTaskReview = (principal: VerifiedHumanPrincipal) =>
  isVerifiedHumanOperatePrincipal(principal) && principal.scopes.includes(AuthFilesystemWriteScope);

export const taskReviewHumanIsLive = Effect.fn("DraftTaskReview.humanIsLive")(function* (
  principal: VerifiedHumanPrincipal,
) {
  if (!canDecideDraftTaskReview(principal)) return false;
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.formatIso(yield* DateTime.now);
  const [row] = yield* sql`
    SELECT 1 FROM auth_sessions AS session
    WHERE session.session_id = ${principal.sessionId} AND session.subject = ${principal.subject}
      AND session.subject <> 'mcp-client' AND session.peer_link_attested = 0
      AND session.revoked_at IS NULL AND session.expires_at > ${now}
      AND (SELECT COUNT(DISTINCT value) FROM json_each(session.scopes)
        WHERE value IN (${AuthOrchestrationReadScope}, ${AuthOrchestrationOperateScope}, ${AuthFilesystemWriteScope})) = 3
  `;
  return row !== undefined;
});

export const taskReviewScopeIsLive = Effect.fn("DraftTaskReview.scopeIsLive")(function* (
  review: DraftTaskReview,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql`
    SELECT 1 FROM exodus_execution_bindings AS b
    JOIN exodus_current_bindings AS cb ON cb.binding_id = b.binding_id
    JOIN exodus_bots AS bot ON bot.bot_id = b.bot_id
    JOIN exodus_threads AS t ON t.thread_id = b.thread_id
    JOIN exodus_projects AS p ON p.project_id = b.project_id
    JOIN exodus_runs AS r ON r.thread_id = t.thread_id
    WHERE b.binding_id = ${review.bindingId} AND b.generation = ${review.bindingGeneration}
      AND b.bot_id = ${review.botId} AND b.conversation_id = ${review.conversationId}
      AND b.thread_id = ${review.threadId} AND b.project_id = ${review.projectId}
      AND b.cwd = ${review.cwd} AND b.kind = 'bot_main' AND b.environment_id = 'local'
      AND b.status = 'valid' AND cb.binding_kind = 'bot_main'
      AND bot.lifecycle = 'active' AND bot.deletion_barrier_at IS NULL
      AND t.project_id = ${review.projectId} AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND (json_extract(t.payload_json, '$.worktreePath') IS NULL OR
        json_extract(t.payload_json, '$.worktreePath') = ${review.cwd})
      AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.workspace_root = ${review.cwd}
      AND p.project_id NOT LIKE 'exodus-isolated-worker:%'
      AND r.run_id = ${review.runId} AND r.status IN ('starting','running','waiting','completed')
      AND ${projectGrantAllows(sql, sql`b.bot_id`, sql`b.project_id`, "work", sql`${review.grantRevision}`)}
  `;
  if (!row) return false;
  const snapshot = yield* readExecutionSnapshot({ runId: review.runId });
  return (
    snapshot !== undefined &&
    snapshot.fileTaskReview !== undefined &&
    sameFileTaskReviewProjectScope(snapshot.fileTaskReview, review) &&
    restrictFileTaskReviewTools(snapshot.allowedToolIds).length ===
      snapshot.allowedToolIds.length &&
    snapshot.allowedSkillIds.length === 0 &&
    Object.keys(snapshot.managedSkillVersions ?? {}).length === 0 &&
    snapshot.bindingId === review.bindingId &&
    snapshot.bindingGeneration === review.bindingGeneration &&
    snapshot.conversationId === review.conversationId &&
    snapshot.t3ThreadId === review.threadId &&
    snapshot.projectId === review.projectId &&
    snapshot.workspaceIdentity.cwd === review.cwd &&
    (!snapshot.origin || snapshot.origin.kind === "user") &&
    !snapshot.inboundPeerWorker &&
    !snapshot.automationGrant &&
    !snapshot.disclosures?.length &&
    !snapshot.matterWorkMessageId &&
    !snapshot.documentDraft &&
    !snapshot.editorDisclosure &&
    !snapshot.publicFeedRequest &&
    snapshot.allowedToolIds.some((id) => id === "mcp__exodus__exodus_file_draft")
  );
});

// The existing lease service reports observed writers, not an OS-wide lock.
// Conservatively defer for any observed writer in this project or same root.
export const taskReviewWriterBusy = (
  review: DraftTaskReview,
  leases: ResourceWriterLease["Service"],
) =>
  leases
    .snapshot()
    .leases.some(
      (lease) =>
        lease.resourceKind === "workspace_file" &&
        (lease.projectId === review.projectId ||
          (lease.workspaceCwd !== undefined &&
            normalizeProjectPathForComparison(lease.workspaceCwd) ===
              normalizeProjectPathForComparison(review.cwd))),
    );

export const taskReviewRootMatches = Effect.fn("DraftTaskReview.rootMatches")(function* (
  review: DraftTaskReview,
) {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* identifyProjectRoot(review.cwd, fs).pipe(Effect.option);
  return (
    Option.isSome(root) &&
    root.value.realPath === review.cwd &&
    root.value.device === review.rootIdentity.device &&
    root.value.inode === review.rootIdentity.inode &&
    root.value.birthtime !== null &&
    root.value.birthtime === review.rootIdentity.birthtime
  );
});

type PreparedTarget = {
  readonly file: DraftTaskReview["files"][number];
  readonly targetIdentity: ReviewedExistingWorkspaceWrite["targetIdentity"];
};

const prepareTarget = Effect.fn("DraftTaskReview.prepareTarget")(function* (
  review: DraftTaskReview,
  file: DraftTaskReview["files"][number],
) {
  const files = yield* WorkspaceFileSystem;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = yield* files.containWriteTarget({
    cwd: review.cwd,
    relativePath: file.relativePath,
  });
  if (
    target.realWorkspaceRoot !== review.cwd ||
    target.relativePath !== file.relativePath ||
    target.realTargetPath !== path.resolve(review.cwd, file.relativePath)
  )
    return undefined;
  const current = yield* files.readFile({ cwd: review.cwd, relativePath: file.relativePath });
  if (
    current.exists === false ||
    current.truncated ||
    current.relativePath !== file.relativePath ||
    current.digest !== file.baseDigest ||
    current.contents !== file.baseContents
  )
    return undefined;
  const stat = yield* fs.lstat(target.realTargetPath);
  if (
    stat.type !== "File" ||
    Option.isNone(stat.ino) ||
    stat.ino.value <= 0n ||
    stat.dev < 0n ||
    Option.isNone(stat.nlink) ||
    stat.nlink.value !== 1n ||
    Option.isNone(stat.birthtime)
  )
    return undefined;
  return {
    file,
    targetIdentity: {
      device: String(stat.dev),
      inode: String(stat.ino.value),
      birthtime: stat.birthtime.value.getTime(),
    },
  } satisfies PreparedTarget;
});

export const prepareTaskReviewTargets = Effect.fn("DraftTaskReview.prepareTargets")(function* (
  review: DraftTaskReview,
) {
  if (!(yield* taskReviewRootMatches(review))) return undefined;
  const prepared: PreparedTarget[] = [];
  const identities = new Set<string>();
  for (const file of review.files) {
    const result = yield* prepareTarget(review, file).pipe(Effect.orElseSucceed(() => undefined));
    if (result === undefined) return undefined;
    const key = result.targetIdentity.device + ":" + result.targetIdentity.inode;
    if (identities.has(key)) return undefined;
    identities.add(key);
    prepared.push(result);
  }
  return (yield* taskReviewRootMatches(review)) ? prepared : undefined;
});
