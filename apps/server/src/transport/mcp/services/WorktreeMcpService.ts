import { CommandId, MessageId, type ProjectId } from "@exodus/contracts/protocol/identity";
import type { ExecutionThreadProjection } from "@exodus/contracts/execution";
import {
  WorktreeMcpFailure,
  type GitCommandError,
  type Project,
  type TaskFolderError,
  type WorktreeMcpContinuationStatus,
  type WorktreeMcpHandoffInput,
  type WorktreeMcpHandoffResult,
  type WorktreeMcpSetupScriptStatus,
  type WorktreeMcpStatusResult,
  type VcsListRefsInput,
  type VcsListRefsResult,
} from "@exodus/contracts/workspace";
import { resolveProjectSettings } from "@exodus/shared/projectSettings";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";

import * as GitWorkflowService from "../../../workspace/source-control/git/workflows/GitWorkflowService.ts";
import * as ThreadManagementService from "../../../execution/threads/ThreadManagementService.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../../../workspace/project/worktrees/ProjectSetupScriptRunner.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as VcsStatusBroadcaster from "../../../workspace/source-control/git/status/VcsStatusBroadcaster.ts";
import * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import type {
  McpInvocationScope,
  McpThreadInvocationScope,
} from "../../../protocol/command/McpInvocationContext.ts";

export class WorktreeMcpService extends Context.Service<
  WorktreeMcpService,
  {
    readonly handoff: (
      scope: McpInvocationScope,
      input: WorktreeMcpHandoffInput,
    ) => Effect.Effect<WorktreeMcpHandoffResult, WorktreeMcpFailure>;
    readonly status: (
      scope: McpInvocationScope,
    ) => Effect.Effect<WorktreeMcpStatusResult, WorktreeMcpFailure>;
    readonly listRefs: (
      input: Omit<VcsListRefsInput, "cwd"> & {
        readonly worktreePath: string | null;
        readonly workspaceRoot: string;
      },
    ) => Effect.Effect<VcsListRefsResult, GitCommandError | PlatformError.PlatformError>;
  }
>()("@exodus/server/transport/mcp/services/WorktreeMcpService") {}

function failure(code: WorktreeMcpFailure["code"], message: string): WorktreeMcpFailure {
  return new WorktreeMcpFailure({ code, message });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

const asOperationFailed = (prefix: string) =>
  Effect.mapError((error: unknown) =>
    failure("operation_failed", `${prefix}: ${errorMessage(error)}`),
  );

const alreadyInWorktreeFailure = (threadId: string, worktreePath: string) =>
  failure(
    "already_in_worktree",
    `Thread '${threadId}' is already attached to worktree '${worktreePath}'.`,
  );

const handoffNote = (continuationStatus: WorktreeMcpContinuationStatus["status"]) =>
  continuationStatus === "scheduled"
    ? "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the queued continuation prompt then starts the next turn inside the worktree with the conversation preserved. The worktree is not removed automatically when the thread is deleted."
    : "Handoff recorded. Changing the workspace detaches this provider session, so the current turn ends shortly after this call; the conversation continues inside the worktree when the thread receives its next message. Pass continuationPrompt to resume automatically. The worktree is not removed automatically when the thread is deleted.";

interface HandoffCreatedWorktree {
  readonly path: string;
  readonly refName: string;
  readonly taskFolder: string | null;
  readonly startedFromOrigin: boolean;
}

interface HandoffServices {
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly gitWorkflow: GitWorkflowService.GitWorkflowService["Service"];
  readonly taskFolders: TaskFolders.TaskFolders["Service"];
  readonly setupScriptRunner: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"];
  readonly loadThread: (
    scope: McpThreadInvocationScope,
  ) => Effect.Effect<Pick<ExecutionThreadProjection, "thread">, WorktreeMcpFailure>;
  readonly loadProject: (
    scope: McpThreadInvocationScope,
    projectId: ProjectId,
  ) => Effect.Effect<Project, WorktreeMcpFailure>;
  readonly readDefaultStartFromOrigin: (
    projectId: ProjectId,
  ) => Effect.Effect<boolean, WorktreeMcpFailure>;
}

// Handoff phases run inside the WorktreeMcpService.performHandoff span.
const validateHandoffTarget = Effect.fnUntraced(function* (
  services: HandoffServices,
  scope: McpThreadInvocationScope,
  input: WorktreeMcpHandoffInput,
) {
  const projection = yield* services.loadThread(scope);
  if (projection.thread.worktreePath !== null) {
    return yield* alreadyInWorktreeFailure(scope.thread.threadId, projection.thread.worktreePath);
  }
  if (projection.thread.archivedAt !== null) {
    return yield* failure(
      "invalid_request",
      `Thread '${scope.thread.threadId}' is archived and cannot be handed off to a worktree.`,
    );
  }
  if (projection.thread.projectId === null) {
    return yield* failure(
      "invalid_request",
      "Threads without a project cannot be handed off to a worktree.",
    );
  }
  const project = yield* services.loadProject(scope, projection.thread.projectId);
  const projectCwd = project.workspaceRoot;
  // A project that tracks repositories moves into a task folder: its own folder, which need
  // not be a repository, and a worktree of each tracked one.
  const taskPlan = yield* services.taskFolders
    .plan({ projectId: project.id })
    .pipe(asOperationFailed("Unable to read the project's repositories"));
  const projectIsRepository = taskPlan === null || taskPlan.projectIsRepository;
  const localStatus = yield* services.gitWorkflow
    .localStatus({ cwd: projectCwd })
    .pipe(asOperationFailed("Unable to read git status"));
  if (projectIsRepository && !localStatus.isRepo) {
    return yield* failure(
      "invalid_request",
      `Project workspace '${projectCwd}' is not a git repository.`,
    );
  }
  const localBranchNames = projectIsRepository
    ? yield* services.gitWorkflow
        .listLocalBranchNames(projectCwd)
        .pipe(asOperationFailed("Unable to list branches"))
    : [];
  if (localBranchNames.includes(input.branch)) {
    const existingRef = yield* services.gitWorkflow
      .listRefs({ cwd: projectCwd, query: input.branch, refKind: "local" })
      .pipe(
        Effect.map((result) =>
          result.refs.find((ref) => ref.name === input.branch && ref.isRemote !== true),
        ),
        Effect.orElseSucceed(() => undefined),
      );
    const checkoutPath = existingRef?.worktreePath ?? null;
    return yield* failure(
      "invalid_request",
      `Branch '${input.branch}' already exists${
        checkoutPath === null ? "" : ` and is checked out at '${checkoutPath}'`
      }. Choose a different branch name, or delete the existing branch${
        checkoutPath === null ? "" : " and its worktree"
      } first.`,
    );
  }
  return { projection, project, projectCwd, taskPlan, projectIsRepository, localStatus };
});

// Handoff phases run inside the WorktreeMcpService.performHandoff span.
const resolveHandoffBase = Effect.fnUntraced(function* (
  services: HandoffServices,
  input: WorktreeMcpHandoffInput,
  target: Effect.Success<ReturnType<typeof validateHandoffTarget>>,
) {
  let baseRef = input.baseRef;
  if (baseRef === undefined && !target.projectIsRepository) {
    // Each repository starts from its own default branch.
    baseRef = "HEAD";
  } else if (baseRef === undefined) {
    if (target.localStatus.refName === null) {
      return yield* failure(
        "invalid_request",
        "Could not determine the current branch of the project workspace (detached HEAD?). Pass baseRef explicitly.",
      );
    }
    baseRef = target.localStatus.refName;
  }
  const startFromOrigin =
    input.startFromOrigin ?? (yield* services.readDefaultStartFromOrigin(target.project.id));
  let worktreeBaseRef = baseRef;
  let baseRefName = baseRef;
  let startedFromOrigin = false;
  if (startFromOrigin && target.projectIsRepository) {
    const resolvedRemoteBase = yield* services.gitWorkflow
      .fetchWorktreeBaseCommit({ cwd: target.projectCwd, refName: baseRef })
      .pipe(asOperationFailed(`Unable to fetch the remote base of '${baseRef}'`));
    if (resolvedRemoteBase !== null) {
      worktreeBaseRef = resolvedRemoteBase.commitSha;
      baseRefName = `refs/remotes/${resolvedRemoteBase.remoteRefName}`;
      startedFromOrigin = true;
    }
  }
  return { baseRef, startFromOrigin, worktreeBaseRef, baseRefName, startedFromOrigin };
});

const createHandoffWorktree = (
  services: HandoffServices,
  input: WorktreeMcpHandoffInput,
  target: Effect.Success<ReturnType<typeof validateHandoffTarget>>,
  base: Effect.Success<ReturnType<typeof resolveHandoffBase>>,
) =>
  Effect.suspend((): Effect.Effect<HandoffCreatedWorktree, GitCommandError | TaskFolderError> =>
    target.taskPlan === null
      ? services.gitWorkflow
          .createWorktree({
            cwd: target.projectCwd,
            refName: base.worktreeBaseRef,
            newRefName: input.branch,
            baseRefName: base.baseRefName,
            path: null,
          })
          .pipe(
            Effect.map((created) => ({
              ...created.worktree,
              taskFolder: null,
              startedFromOrigin: base.startedFromOrigin,
            })),
          )
      : services.taskFolders
          .create({
            plan: target.taskPlan,
            branch: input.branch,
            projectStart: { refName: base.worktreeBaseRef, baseRefName: base.baseRefName },
            baseBranch: input.baseRef,
            startFromOrigin: base.startFromOrigin,
          })
          .pipe(
            Effect.map((created) => ({
              path: created.taskFolder.projectPath,
              refName: created.branch,
              taskFolder: created.taskFolder.root,
              // A layout command is handed the branch name, not the fetched commit.
              startedFromOrigin:
                !created.laidOutByProject &&
                (base.startedFromOrigin || created.repositoriesStartedFromOrigin),
            })),
          ),
  ).pipe(asOperationFailed("Unable to create the worktree"));

const removeHandoffWorktree = (
  services: HandoffServices,
  projectCwd: string,
  worktree: HandoffCreatedWorktree,
) =>
  Effect.suspend((): Effect.Effect<unknown, GitCommandError | TaskFolderError> =>
    worktree.taskFolder === null
      ? services.gitWorkflow
          .removeWorktree({ cwd: projectCwd, path: worktree.path, force: true })
          .pipe(
            Effect.andThen(
              Effect.suspend(() =>
                services.gitWorkflow.deleteLocalBranch({
                  cwd: projectCwd,
                  refName: worktree.refName,
                  force: true,
                }),
              ),
            ),
          )
      : services.taskFolders.remove({
          root: worktree.taskFolder,
          force: true,
          forget: true,
          deleteBranch: worktree.refName,
        }),
  ).pipe(Effect.ignoreCause({ log: true }));

// Handoff phases run inside the WorktreeMcpService.performHandoff span.
const recheckAndBindHandoff = Effect.fnUntraced(function* (
  services: HandoffServices,
  scope: McpThreadInvocationScope,
  input: WorktreeMcpHandoffInput,
  ids: { readonly commandId: CommandId; readonly continuationMessageId: MessageId },
  worktree: HandoffCreatedWorktree,
  projectCwd: string,
) {
  return yield* Effect.gen(function* () {
    // A concurrent UI binding may have landed during git work; do not orphan a second worktree.
    const recheck = yield* services.loadThread(scope);
    if (recheck.thread.worktreePath !== null) {
      return yield* alreadyInWorktreeFailure(scope.thread.threadId, recheck.thread.worktreePath);
    }
    if (recheck.thread.archivedAt !== null) {
      return yield* failure(
        "invalid_request",
        `Thread '${scope.thread.threadId}' was archived while the worktree was being created; the handoff was rolled back.`,
      );
    }
    return yield* services.threadManagement
      .dispatch({
        type: "thread.metadata.update",
        commandId: ids.commandId,
        threadId: scope.thread.threadId,
        branch: worktree.refName,
        worktreePath: worktree.path,
        expectedWorktreePath: null,
        // Binding detaches the session and ends the caller; a later send could lose the race.
        ...(input.continuationPrompt === undefined
          ? {}
          : {
              continuation: {
                messageId: ids.continuationMessageId,
                text: input.continuationPrompt,
              },
            }),
      })
      .pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause as Cause.Cause<never>)
            : Effect.fail(
                failure(
                  "operation_failed",
                  `Unable to re-point the thread at the worktree: ${errorMessage(Cause.squash(cause))}`,
                ),
              ),
        ),
      );
  }).pipe(
    // Do not remove on interruption alone; the thread binding may already have committed.
    Effect.onError((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : removeHandoffWorktree(services, projectCwd, worktree),
    ),
  );
});

const runHandoffSetupScript = (
  services: HandoffServices,
  scope: McpThreadInvocationScope,
  target: Effect.Success<ReturnType<typeof validateHandoffTarget>>,
  worktreePath: string,
  enabled: boolean,
): Effect.Effect<WorktreeMcpSetupScriptStatus> =>
  enabled
    ? services.setupScriptRunner
        .runForThread({
          threadId: scope.thread.threadId,
          projectId: target.project.id,
          projectCwd: target.projectCwd,
          worktreePath,
          project: {
            id: target.project.id,
            workspaceRoot: target.project.workspaceRoot,
            scripts: target.project.scripts,
          },
        })
        .pipe(
          Effect.map((result): WorktreeMcpSetupScriptStatus =>
            result.status === "started"
              ? {
                  status: "started",
                  scriptName: result.scriptName,
                  terminalId: result.terminalId,
                }
              : result.status === "skipped-for-link"
                ? { status: "skipped" }
                : { status: "no-script" },
          ),
          Effect.catchCause((cause: Cause.Cause<unknown>) => {
            const detail = errorMessage(Cause.squash(cause));
            return Effect.logWarning("worktree handoff setup script failed", {
              threadId: scope.thread.threadId,
              worktreePath,
              detail,
            }).pipe(Effect.as({ status: "failed", detail } as const));
          }),
        )
    : Effect.succeed({ status: "skipped" } as const);

const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const fileSystem = yield* FileSystem.FileSystem;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;
  const setupScriptRunner = yield* ProjectSetupScriptRunner.ProjectSetupScriptRunner;
  const vcsStatusBroadcaster = yield* VcsStatusBroadcaster.VcsStatusBroadcaster;
  const taskFolders = yield* TaskFolders.TaskFolders;

  // Serialize handoffs per thread to avoid creating two worktrees and orphaning one.
  const handoffThreadsInFlight = new Set<string>();

  const requireThreadScope = (scope: McpInvocationScope) =>
    scope.thread === undefined
      ? Effect.fail(
          failure(
            "thread_credential_required",
            "Worktree handoff and status act as the calling Exodus thread, so they need an agent running inside Exodus.",
          ),
        )
      : Effect.succeed(scope as McpThreadInvocationScope);

  const requireCapability = (scope: McpInvocationScope) =>
    scope.capabilities.has("worktree")
      ? Effect.void
      : Effect.fail(
          failure("capability_denied", "This MCP credential does not grant worktree capabilities."),
        );

  const loadThread = (scope: McpThreadInvocationScope) =>
    threadManagement.getThreadRecords(scope.thread.threadId, []).pipe(
      Effect.mapError((error) =>
        error._tag === "OrchestratorProjectionError"
          ? failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`)
          : failure(
              "operation_failed",
              `Unable to read thread ${scope.thread.threadId}: ${errorMessage(error)}`,
            ),
      ),
      Effect.filterOrFail(
        (projection) => projection.thread.deletedAt === null,
        () => failure("thread_not_found", `Thread '${scope.thread.threadId}' was not found.`),
      ),
    );

  const loadProject = (scope: McpThreadInvocationScope, projectId: ProjectId) =>
    projects.getById(projectId).pipe(
      asOperationFailed(`Unable to read project ${projectId}`),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              failure(
                "project_not_found",
                `Project '${projectId}' was not found for thread '${scope.thread.threadId}'.`,
              ),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

  const readDefaultStartFromOrigin = (projectId: ProjectId) =>
    serverSettings.getSettings.pipe(
      Effect.map(
        (settings) =>
          resolveProjectSettings(settings, projectId).settings.newWorktreesStartFromOrigin,
      ),
      asOperationFailed("Unable to read server settings"),
    );

  const handoffIds = (scope: McpThreadInvocationScope) =>
    random.uuidV4().pipe(
      Effect.map((uuid) => {
        const part = (kind: string, operation: string) =>
          [kind, "mcp", encodeURIComponent(scope.thread.providerSessionId), operation, uuid].join(
            ":",
          );
        return {
          commandId: CommandId.make(part("command", "worktree-handoff")),
          continuationMessageId: MessageId.make(part("message", "worktree-continuation")),
        };
      }),
      Effect.orDie,
    );

  const handoffServices: HandoffServices = {
    threadManagement,
    gitWorkflow,
    taskFolders,
    setupScriptRunner,
    loadThread,
    loadProject,
    readDefaultStartFromOrigin,
  };

  const performHandoff = Effect.fn("WorktreeMcpService.performHandoff")(function* (
    scope: McpThreadInvocationScope,
    input: WorktreeMcpHandoffInput,
  ) {
    const target = yield* validateHandoffTarget(handoffServices, scope, input);
    const base = yield* resolveHandoffBase(handoffServices, input, target);
    const ids = yield* handoffIds(scope);

    // Mask interruption after worktree creation through setup; binding can detach and interrupt the caller.
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const worktree = yield* restore(
          createHandoffWorktree(handoffServices, input, target, base),
        );
        const bound = yield* recheckAndBindHandoff(
          handoffServices,
          scope,
          input,
          ids,
          worktree,
          target.projectCwd,
        );
        const continuation: WorktreeMcpContinuationStatus =
          input.continuationPrompt === undefined
            ? { status: "skipped" }
            : {
                status: "scheduled",
                delivery: bound.storedEvents.some(
                  ({ event }) => event.type === "run.created" && event.payload.status !== "queued",
                )
                  ? "started"
                  : "queued",
              };
        yield* vcsStatusBroadcaster
          .refreshStatus(worktree.path)
          .pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach);
        const setupScript = yield* runHandoffSetupScript(
          handoffServices,
          scope,
          target,
          worktree.path,
          input.runSetupScript ?? true,
        );
        const result: WorktreeMcpHandoffResult = {
          worktreePath: worktree.path,
          branch: worktree.refName,
          baseRef: base.baseRef,
          startedFromOrigin: worktree.startedFromOrigin,
          setupScript,
          continuation,
          note: handoffNote(continuation.status),
        };
        return result;
      }),
    );
  });

  const handoff: WorktreeMcpService["Service"]["handoff"] = Effect.fn("WorktreeMcpService.handoff")(
    function* (callerScope, input) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      // Acquire and register cleanup atomically so cancellation cannot strand the guard until restart.
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.suspend(() => {
          if (handoffThreadsInFlight.has(scope.thread.threadId)) {
            return Effect.fail(
              failure(
                "handoff_in_progress",
                `A worktree handoff is already in progress for thread '${scope.thread.threadId}'.`,
              ),
            );
          }
          handoffThreadsInFlight.add(scope.thread.threadId);
          return restore(performHandoff(scope, input)).pipe(
            Effect.ensuring(
              Effect.sync(() => handoffThreadsInFlight.delete(scope.thread.threadId)),
            ),
          );
        }),
      );
    },
  );

  const status: WorktreeMcpService["Service"]["status"] = Effect.fn("WorktreeMcpService.status")(
    function* (callerScope) {
      yield* requireCapability(callerScope);
      const scope = yield* requireThreadScope(callerScope);
      const projection = yield* loadThread(scope);
      if (projection.thread.projectId === null) {
        return yield* failure(
          "invalid_request",
          "Threads without a project have no worktree status.",
        );
      }
      const project = yield* loadProject(scope, projection.thread.projectId);

      const defaultStartFromOrigin = yield* readDefaultStartFromOrigin(project.id);

      const result: WorktreeMcpStatusResult = {
        attached: projection.thread.worktreePath !== null,
        worktreePath: projection.thread.worktreePath,
        branch: projection.thread.branch,
        projectWorkspaceRoot: project.workspaceRoot,
        defaultStartFromOrigin,
      };
      return result;
    },
  );

  const listRefs: WorktreeMcpService["Service"]["listRefs"] = Effect.fn(
    "WorktreeMcpService.listRefs",
  )(function* ({ worktreePath, workspaceRoot, ...refs }) {
    // Storage cleanup removes a worktree but keeps its path on the thread.
    const cwd =
      worktreePath !== null && (yield* fileSystem.exists(worktreePath))
        ? worktreePath
        : workspaceRoot;
    return yield* gitWorkflow.listRefs({ ...refs, cwd });
  });

  return WorktreeMcpService.of({ handoff, status, listRefs });
});

export const layer: Layer.Layer<
  WorktreeMcpService,
  never,
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | ThreadManagementService.ThreadManagementService
  | ProjectService.ProjectService
  | ServerSettings.ServerSettingsService
  | GitWorkflowService.GitWorkflowService
  | ProjectSetupScriptRunner.ProjectSetupScriptRunner
  | VcsStatusBroadcaster.VcsStatusBroadcaster
  | TaskFolders.TaskFolders
> = Layer.effect(WorktreeMcpService, make);
