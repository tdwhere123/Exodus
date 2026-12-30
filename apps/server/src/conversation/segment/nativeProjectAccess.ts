import { isNativeReadTool, isNativeShellTool } from "@exodus/provider-core/server/toolCeiling";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ProjectGrantRequestId, RunId } from "@exodus/contracts/protocol/identity";
import { canonicalStatePath, isPathWithin } from "@exodus/shared/devHome";
import * as HostProcess from "@exodus/shared/HostProcess";
import { isUnsafeProjectPath } from "../../platform/filesystem/projectDirectory.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { readSegmentProjectInTx } from "./segmentStore.ts";
import { readGrant, readStoredGrant } from "../../access/project-grants/ProjectGrants.ts";
import {
  decodePendingProjectGrantPayload,
  readProjectGrantRequestWithPayloadInTx,
} from "../../access/project-grants/projectGrantRequestStore.ts";
import { SourceAuthorization } from "../../access/disclosure/SourceAuthorization.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import * as Option from "effect/Option";
import { readExecutionSnapshot } from "../../execution/binding/executionSnapshots.ts";
import {
  findContainingRegisteredProject,
  requestBotProjectAccess,
  validateDirectoryAccessPath,
} from "./projectAccessRequest.ts";

const denied = { _tag: "permission_denied" } as const;
export interface NativeProjectOperation {
  readonly id: string;
  readonly tool: string;
  readonly path: string;
  readonly summary?: string;
  readonly requestId?: ProjectGrantRequestId;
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

// Each poll re-enters through the authenticated execution barrier. A pending row never
// authorizes a file access and no SQLite transaction is held while the user decides.
export const checkNativeProjectAccess = Effect.fn("NativeProjectAccess.check")(function* (
  caller: ExecutionCallerContext,
  runId: RunId,
  input: NativeProjectOperation,
  preview: boolean,
) {
  const snapshot = yield* readExecutionSnapshot({ runId });
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const auth = yield* SourceAuthorization;
  const access = isNativeReadTool(input.tool) ? "read" : "work";
  const isShell = isNativeShellTool(input.tool);
  if (
    !snapshot ||
    snapshot.bindingId !== caller.bindingId ||
    snapshot.bindingGeneration !== caller.generation ||
    snapshot.inboundPeerWorker ||
    !snapshot.allowedToolIds.some((id) => id === input.tool) ||
    (access === "work" && !isShell && input.tool !== "edit" && input.tool !== "write") ||
    !path.isAbsolute(input.path) ||
    path.normalize(input.path) !== input.path
  )
    return yield* Effect.fail(denied);
  const cwd = yield* fs.realPath(snapshot.workspaceIdentity.cwd);
  if (!isShell) yield* checkNativeFileTarget(input.path, input.tool);
  const local = input.path === cwd || isPathWithin(path, cwd, input.path);
  if (isShell && input.path !== cwd) return yield* Effect.fail(denied);
  if (!local && caller.kind !== "bot_main") return yield* Effect.fail(denied);
  if (local && !caller.projectId) return yield* Effect.fail(denied);
  const { root, projectId } = local
    ? { root: cwd, projectId: caller.projectId }
    : yield* resolveOutsideProject(input.path);
  const grant = projectId ? yield* readGrant(caller.botId, projectId) : undefined;
  // A managed worktree is pinned by the run snapshot. Its project owns the
  // grant, while the invocation must remain inside that particular worktree.
  let permissionRoot = root;
  if (
    local &&
    projectId &&
    snapshot.workspaceIdentity.cwdSource === "worktreePath" &&
    (input.requestId || grant?.access !== "work")
  ) {
    const project = yield* readSegmentProjectInTx(projectId);
    if (!project) return yield* Effect.fail(denied);
    permissionRoot = yield* fs.realPath(project.cwd);
  }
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
  const admission = yield* Effect.serviceOption(CommandAdmission);
  if (Option.isNone(admission)) return yield* Effect.fail(denied);
  const requested = yield* requestBotProjectAccess({
    caller,
    path: permissionRoot,
    access,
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
  if (!requested.requestId) return yield* Effect.fail(denied);
  return { status: 202, requestId: requested.requestId } as const;
});
