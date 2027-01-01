import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { SourceAuthorization } from "../../../../../access/disclosure/SourceAuthorization.ts";
import {
  readFileTaskReviewProjectScope,
  sameFileTaskReviewProjectScope,
} from "../../../../../access/project-grants/fileTaskReviewScope.ts";
import { FileDraftToolName } from "../../../../../access/tool-policy/toolCatalog.ts";
import { readBotById } from "../../../../../bot/identity/botStore.ts";
import { readExecutionSnapshot } from "../../../../../execution/binding/executionSnapshots.ts";
import { ThreadManagementService } from "../../../../../execution/threads/ThreadManagementService.ts";
import {
  readToolExecutionCaller,
  type ToolExecutionCredential,
} from "../../../../../source/reader/personaAccess.ts";
import { DraftProposalStore } from "../../../../../workspace/files/leases/draftProposalStore.ts";
import {
  sameDraftTaskScope,
  type DraftTaskReviewChange,
  type DraftTaskReviewScope,
} from "../../../../../workspace/files/leases/draftTaskReviewStore.ts";
import { ProjectService } from "../../../../../workspace/project/store/ProjectService.ts";

const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const unavailable = () =>
  new OrchestratorMcpFailure({
    code: "orchestration_error",
    message: "File task proposal unavailable.",
  });
const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Task proposals require the current Main run and its existing local work grant.",
});
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

interface TaskCaller {
  readonly caller: ExecutionCallerContext;
  readonly credential: ToolExecutionCredential;
  readonly cwd: string;
}

export const readTaskScope = Effect.fn("FileTaskReview.authorize")(function* (input: TaskCaller) {
  const { caller, credential, cwd } = input;
  const auth = yield* SourceAuthorization;
  const live = yield* readToolExecutionCaller(auth, credential, FileDraftToolName).pipe(
    Effect.mapError(unavailable),
  );
  if (
    !live ||
    live.kind !== "bot_main" ||
    live.projectId === null ||
    live.bindingId !== caller.bindingId ||
    live.generation !== caller.generation ||
    live.threadId !== caller.threadId ||
    live.conversationId !== caller.conversationId ||
    live.botId !== caller.botId ||
    live.projectId !== caller.projectId
  )
    return yield* denied;
  const snapshot = yield* readExecutionSnapshot({ runId: credential.execution.runId }).pipe(
    Effect.mapError(unavailable),
  );
  if (
    !snapshot?.fileTaskReview ||
    snapshot.bindingId !== live.bindingId ||
    snapshot.bindingGeneration !== live.generation ||
    snapshot.t3ThreadId !== live.threadId ||
    snapshot.projectId !== live.projectId ||
    snapshot.conversationId !== live.conversationId ||
    snapshot.workspaceIdentity.cwd !== cwd ||
    (snapshot.origin && snapshot.origin.kind !== "user") ||
    snapshot.inboundPeerWorker ||
    snapshot.automationGrant ||
    snapshot.disclosures?.length ||
    snapshot.documentDraft ||
    snapshot.editorDisclosure ||
    snapshot.publicFeedRequest ||
    snapshot.matterWorkMessageId
  )
    return yield* denied;
  const projects = yield* ProjectService;
  const project = yield* projects.getById(live.projectId).pipe(Effect.mapError(unavailable));
  const threads = yield* ThreadManagementService;
  const shell = yield* threads.getThreadShell(live.threadId).pipe(Effect.mapError(unavailable));
  if (
    Option.isNone(project) ||
    project.value.workspaceRoot !== cwd ||
    !shell ||
    shell.deletedAt !== null ||
    shell.projectId !== live.projectId ||
    (shell.worktreePath !== null && shell.worktreePath !== cwd)
  )
    return yield* denied;
  const fs = yield* FileSystem.FileSystem;
  const projectScope = yield* readFileTaskReviewProjectScope(
    live.botId,
    live.projectId,
    cwd,
    fs,
  ).pipe(Effect.mapError(unavailable));
  if (!projectScope || !sameFileTaskReviewProjectScope(projectScope, snapshot.fileTaskReview))
    return yield* denied;
  const bot = yield* readBotById(live.botId).pipe(Effect.mapError(unavailable));
  if (!bot) return yield* denied;
  return {
    runId: credential.execution.runId,
    threadId: live.threadId,
    bindingId: live.bindingId,
    bindingGeneration: live.generation,
    conversationId: live.conversationId,
    botId: live.botId,
    authorLabel: bot.name,
    projectId: live.projectId,
    cwd,
    ...projectScope,
  } satisfies DraftTaskReviewScope;
});

export const submitFileTaskReview = Effect.fn("FileTaskReview.submit")(function* (
  caller: TaskCaller,
  changes: readonly DraftTaskReviewChange[],
) {
  const sql = yield* SqlClient.SqlClient;
  const drafts = yield* DraftProposalStore;
  const { review, reused } = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        const scope = yield* readTaskScope(caller);
        const group = yield* drafts
          .submitTaskReviewInTx(scope, changes)
          .pipe(
            Effect.mapError((error) =>
              error.reason === "write_failed"
                ? unavailable()
                : invalid(
                    error.reason === "not_pending"
                      ? "This Main task already has a different immutable proposal."
                      : error.reason === "stale"
                        ? "A file baseline changed or could not be verified. Reload all baselines."
                        : "Submit distinct existing plain-text files within the task proposal size limits.",
                  ),
            ),
          );
        const current = yield* readTaskScope(caller);
        if (!sameDraftTaskScope(scope, current)) return yield* denied;
        return group;
      }),
    )
    .pipe(Effect.mapError((error) => (isMcpFailure(error) ? error : unavailable())));
  // Publish only the committed proposal. Repeating an identical live request reads the same group.
  yield* drafts.publishTaskReviewSnapshot().pipe(Effect.mapError(unavailable));
  return {
    operation: "submit_task" as const,
    reviewId: review.reviewId,
    manifestDigest: review.manifestDigest,
    status: "proposed" as const,
    reused,
    files: review.files.map(({ proposalId, relativePath, baseDigest, resultDigest }) => ({
      proposalId,
      relativePath,
      baseDigest,
      resultDigest,
    })),
  };
});
