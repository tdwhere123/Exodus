import { isNativeReadTool, isNativeShellTool } from "@exodus/provider-core/server/toolCeiling";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ProjectGrantRequestId, ProjectId, RunId } from "@exodus/contracts/protocol/identity";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isUnsafeProjectPath } from "../../platform/filesystem/projectDirectory.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { ManagedProjectFolders } from "../../workspace/project/ManagedProjectFoldersTag.ts";
import { readSegmentProjectInTx } from "./segmentStore.ts";
import { readGrant, readStoredGrant } from "../../access/project-grants/ProjectGrants.ts";
import {
  decodePendingProjectGrantPayload,
  readProjectGrantRequestWithPayloadInTx,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import * as Option from "effect/Option";
import {
  readExecutionSnapshot,
  hasMessageBoundPermission,
} from "../../execution/binding/executionSnapshots.ts";
import {
  findContainingRegisteredProject,
  requestBotProjectAccess,
  validateDirectoryAccessPath,
} from "./projectAccessRequest.ts";

import {
  authorizePersonalReadTarget,
  type PersonalReadScopeProof,
} from "./personal-read/personalReadFolders.ts";

const denied = { _tag: "permission_denied" } as const;
export interface NativeProjectOperation {
  readonly id: string;
  readonly tool: string;
  readonly path: string;
  readonly summary?: string;
  readonly requestId?: ProjectGrantRequestId;
  readonly personalReadScope?: PersonalReadScopeProof;
}

// The managed adapter sends the resolved path. Do not turn a link substituted
// after resolution into a request for a different file or directory.
export const checkNativeFileTarget = Effect.fn("NativeProjectAccess.checkFileTarget")(function* (
  target: string,
  tool: string,
  workspace?: string,
) {
  const path = yield* Path.Path;
  if (
    isUnsafeProjectPath(target, yield* HostProcess.isWindows) ||
    !path.isAbsolute(target) ||
    path.normalize(target) !== target
  )
    return yield* Effect.fail(denied);
  const fs = yield* FileSystem.FileSystem;
  const actual = yield* canonicalStatePath(target);
  if (actual !== target) return yield* Effect.fail(denied);
  if (workspace !== undefined && !isPathWithin(path, yield* fs.realPath(workspace), actual))
    return yield* Effect.fail(denied);
  // A missing leaf inside an authorized folder is a file error, not a grant failure.
  const stat = yield* fs
    .lstat(actual)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined));
  if (stat && stat.type !== "File" && !(isNativeReadTool(tool) && stat.type === "Directory"))
    return yield* Effect.fail(denied);
});

const resolveOutsideProject = Effect.fn("NativeProjectAccess.resolveOutsideProject")(function* (
  targetPath: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  let directory = targetPath;
  // Never broaden a missing path to an arbitrary existing ancestor.
  if ((yield* fs.stat(directory).pipe(Effect.orElseSucceed(() => undefined)))?.type !== "Directory")
    directory = path.dirname(directory);
  const matched = yield* findContainingRegisteredProject(targetPath);
  const target = yield* validateDirectoryAccessPath(matched?.realRoot ?? directory);
  const root = target.realPath;

  if (targetPath !== root && !isPathWithin(path, root, targetPath))
    return yield* Effect.fail(denied);

  return { root, projectId: matched?.projectId ?? null };
});

/** A personal Main may change files only in its exact Host-owned scratch folder. */
export const checkOwnedMainScratch = Effect.fn("NativeProjectAccess.checkOwnedMainScratch")(
  function* (
    caller: ExecutionCallerContext,
    runId: RunId,
    snapshot: NonNullable<Effect.Success<ReturnType<typeof readExecutionSnapshot>>>,
    cwd: string,
  ) {
    if (
      caller.kind !== "bot_main" ||
      caller.projectId !== null ||
      snapshot.projectId !== null ||
      snapshot.t3ThreadId !== caller.threadId ||
      snapshot.conversationId !== caller.conversationId ||
      snapshot.workspaceIdentity.cwdSource !== "worktreePath" ||
      snapshot.workspaceIdentity.cwd !== cwd ||
      snapshot.workspaceIdentity.trackedRoots.length !== 0 ||
      snapshot.workspaceIdentity.extraRoots.length !== 0 ||
      snapshot.automationGrant != null ||
      (snapshot.origin != null && snapshot.origin.kind !== "user")
    )
      return yield* Effect.fail(denied);

    const folders = yield* Effect.serviceOption(ManagedProjectFolders);
    if (Option.isNone(folders)) return yield* Effect.fail(denied);
    const managedRoot = yield* folders.value.scratchRoot;
    if (Option.isNone(managedRoot)) return yield* Effect.fail(denied);

    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(managedRoot.value);
    if (
      // An ancestor of the configured root can have a platform alias. Allocation
      // freezes the canonical child, so retargeting that alias cannot move the Run.
      (yield* fs.lstat(managedRoot.value)).type !== "Directory" ||
      path.dirname(cwd) !== root ||
      cwd === root ||
      (yield* fs.lstat(cwd)).type !== "Directory" ||
      (yield* fs.realPath(cwd)) !== cwd
    )
      return yield* Effect.fail(denied);

    const sql = yield* SqlClient.SqlClient;
    const [owned] = yield* sql`
      SELECT 1
      FROM exodus_execution_bindings AS binding
      JOIN exodus_threads AS thread ON thread.thread_id = binding.thread_id
      JOIN exodus_bots AS bot ON bot.bot_id = binding.bot_id
      JOIN exodus_runs AS run ON run.thread_id = thread.thread_id
      WHERE binding.binding_id = ${caller.bindingId}
        AND binding.generation = ${caller.generation}
        AND binding.conversation_id = ${caller.conversationId}
        AND binding.bot_id = ${caller.botId}
        AND binding.kind = 'bot_main'
        AND binding.project_id IS NULL
        AND binding.thread_id = ${caller.threadId}
        AND binding.cwd = ${cwd}
        AND binding.status = 'valid'
        AND bot.lifecycle = 'active'
        AND bot.deletion_barrier_at IS NULL
        AND thread.workspace_kind = 'scratch'
        AND thread.project_id IS NULL
        AND thread.deleted_at IS NULL
        AND thread.archived_at IS NULL
        AND json_extract(thread.payload_json, '$.worktreePath') = ${cwd}
        AND run.run_id = ${runId}
        AND run.status IN ('running', 'waiting')
    `;
    if (!owned) return yield* Effect.fail(denied);
  },
);

const checkManagedScratchAccess = Effect.fn("NativeProjectAccess.checkManagedScratch")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  snapshot: NonNullable<Effect.Success<ReturnType<typeof readExecutionSnapshot>>>,
  cwd: string,
  input: NativeProjectOperation,
) {
  if (
    input.requestId !== undefined ||
    (!isNativeReadTool(input.tool) && input.tool !== "write" && input.tool !== "edit")
  ) {
    return yield* Effect.fail(denied);
  }
  yield* checkOwnedMainScratch(caller, runId, snapshot, cwd);
});

const readNativeOperationSnapshot = Effect.fn("NativeProjectAccess.operationSnapshot")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  input: NativeProjectOperation,
) {
  const snapshot = yield* readExecutionSnapshot({ runId });
  const path = yield* Path.Path;
  const access = isNativeReadTool(input.tool) ? "read" : "work";
  const isShell = isNativeShellTool(input.tool);
  if (
    !snapshot ||
    snapshot.bindingId !== caller.bindingId ||
    snapshot.bindingGeneration !== caller.generation ||
    snapshot.inboundPeerWorker ||
    snapshot.fileTaskReview ||
    !snapshot.allowedToolIds.some((id) => id === input.tool) ||
    (access === "work" && !isShell && input.tool !== "edit" && input.tool !== "write") ||
    !path.isAbsolute(input.path) ||
    path.normalize(input.path) !== input.path
  )
    return yield* Effect.fail(denied);
  return { snapshot, access, isShell } as const;
});

// Each poll re-enters through the authenticated execution barrier. A pending row never
// authorizes a file access and no SQLite transaction is held while the user decides.
interface CheckedProjectScope {
  readonly root: string;
  readonly projectId: ProjectId | null;
  readonly permissionRoot: string;
}

const inspectNativeProjectAccess = Effect.fn("NativeProjectAccess.inspect")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  input: NativeProjectOperation,
  preview: boolean,
  expected?: CheckedProjectScope,
) {
  const { snapshot, access, isShell } = yield* readNativeOperationSnapshot(caller, runId, input);
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const auth = yield* SourceAuthorization;
  const cwd = yield* fs.realPath(snapshot.workspaceIdentity.cwd);
  if (!isShell) yield* checkNativeFileTarget(input.path, input.tool);
  const local = input.path === cwd || isPathWithin(path, cwd, input.path);
  if (isShell && input.path !== cwd) return yield* Effect.fail(denied);
  if (!local && caller.kind !== "bot_main") return yield* Effect.fail(denied);
  if (local && caller.projectId === null) {
    if (expected || isShell || input.personalReadScope) return yield* Effect.fail(denied);
    yield* checkManagedScratchAccess(caller, runId, snapshot, cwd, input);
    return { status: 200, root: cwd, once: false } as const;
  }
  const { root, projectId } = local
    ? { root: cwd, projectId: caller.projectId }
    : yield* resolveOutsideProject(input.path);
  if (
    !local &&
    caller.kind === "bot_main" &&
    caller.projectId === null &&
    access === "read" &&
    projectId === null &&
    input.requestId === undefined
  ) {
    if (expected || hasMessageBoundPermission(snapshot) || snapshot.disclosures?.length)
      return yield* Effect.fail(denied);
    yield* checkManagedScratchAccess(caller, runId, snapshot, cwd, input);
    return yield* authorizePersonalReadTarget(caller, runId, input, preview);
  }
  if (input.personalReadScope !== undefined) return yield* Effect.fail(denied);
  const grant = projectId ? yield* readGrant(caller.botId, projectId) : undefined;
  // A managed worktree is pinned by the run snapshot. Its project owns the
  // grant, while the invocation must remain inside that particular worktree.
  let permissionRoot = root;
  if (
    local &&
    projectId &&
    snapshot.workspaceIdentity.cwdSource === "worktreePath" &&
    (expected || input.requestId || grant?.access !== "work")
  ) {
    const project = yield* readSegmentProjectInTx(projectId);
    if (!project) return yield* Effect.fail(denied);
    permissionRoot = yield* fs.realPath(project.cwd);
  }
  const scope = { root, projectId, permissionRoot };
  if (
    expected &&
    (scope.root !== expected.root ||
      scope.projectId !== expected.projectId ||
      scope.permissionRoot !== expected.permissionRoot)
  )
    return yield* Effect.fail(denied);
  let once = false;
  if (input.requestId) {
    const stored = yield* readProjectGrantRequestWithPayloadInTx(input.requestId);
    if (!stored?.pendingPayloadJson) return yield* Effect.fail(denied);
    const payload = yield* decodePendingProjectGrantPayload(stored.pendingPayloadJson);
    if (
      payload.kind !== "project_access" ||
      payload.botId !== caller.botId ||
      payload.conversationId !== caller.conversationId ||
      payload.target.realPath !== permissionRoot ||
      payload.operation?.runId !== runId ||
      payload.operation.bindingId !== caller.bindingId ||
      payload.operation.id !== input.id ||
      payload.operation.tool !== input.tool ||
      payload.operation.summary !== input.summary ||
      payload.operation.path !== input.path
    )
      return yield* Effect.fail(denied);
    if (stored.request.status === "pending")
      return { status: 202, requestId: input.requestId } as const;
    if (
      stored.request.status !== "approved" ||
      !projectId ||
      stored.request.projectId !== projectId
    )
      return yield* Effect.fail(denied);
    const actual = yield* validateDirectoryAccessPath(permissionRoot);
    if (
      actual.inode !== payload.target.inode ||
      actual.device !== payload.target.device ||
      actual.birthtime !== payload.target.birthtime
    )
      return yield* Effect.fail(denied);
    if (payload.operation.once) {
      const current = yield* readStoredGrant(caller.botId, projectId);
      once = (current?.revision ?? null) === payload.target.grantRevision;
    }
  }
  if (
    projectId &&
    grant?.status === "active" &&
    (access === "read" || grant.access === "work" || once)
  ) {
    if (!local && (yield* auth.authorizeProjectAccess(caller, projectId)).decision !== "allow")
      return yield* Effect.fail(denied);
    return { status: 200, root, once } as const;
  }
  if (!preview || input.requestId || !snapshot.conversationId || snapshot.automationGrant)
    return yield* Effect.fail(denied);
  return { status: "needs_request", scope, access } as const;
});

export const checkNativeProjectAccess = Effect.fn("NativeProjectAccess.check")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  input: NativeProjectOperation,
  preview: boolean,
) {
  const checked = yield* inspectNativeProjectAccess(caller, runId, input, preview);
  if (checked.status !== "needs_request") return checked;
  const admission = yield* Effect.serviceOption(CommandAdmission);
  if (Option.isNone(admission)) return yield* Effect.fail(denied);
  const requested = yield* requestBotProjectAccess({
    caller,
    path: checked.scope.permissionRoot,
    access: checked.access,
    reason: [input.tool + " · " + input.path, input.summary].filter(Boolean).join("\n"),
    operation: {
      id: input.id,
      tool: input.tool,
      path: input.path,
      ...(input.summary ? { summary: input.summary } : {}),
      runId,
      bindingId: caller.bindingId,
    },
  }).pipe(Effect.provideService(CommandAdmission, admission.value));
  if (requested.status === "already_accessible") {
    if (
      requested.projectId !== checked.scope.projectId ||
      requested.workspaceRoot !== checked.scope.permissionRoot
    )
      return yield* Effect.fail(denied);
    // This is not an operation approval. Re-run the full guard without creating
    // another request, and leave independent per-tool approval unchanged.
    const verified = yield* inspectNativeProjectAccess(caller, runId, input, false, checked.scope);
    if (verified.status !== 200) return yield* Effect.fail(denied);
    return verified;
  }
  if (!requested.requestId) return yield* Effect.fail(denied);
  return { status: 202, requestId: requested.requestId } as const;
});
