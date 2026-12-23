import { transferDocument } from "../../../content/conversion/documentTransfer.ts";
import {
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceContextResolutionError,
  ChatAttachmentId,
  PersistChatAttachmentsError,
  SOURCE_CONTROL_MEDIA_ASSET,
} from "@exodus/contracts/content";
import { CommandId, type MessageId, type ThreadId } from "@exodus/contracts/protocol/identity";
import {
  FilesystemBrowseError,
  ProjectListEntriesError,
  ProjectMutationError,
  ProjectReadFileError,
  ProjectSearchContentsError,
  ProjectSearchEntriesError,
  ProjectWriteFileError,
  type FilesystemBrowseFailure,
  type ProjectEntriesFailure,
  type ProjectFileFailure,
  type ProjectFileOperation,
  type ProjectMutation,
} from "@exodus/contracts/workspace";
import { OrchestrationDispatchCommandError } from "@exodus/contracts/execution";
import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { isNetworkPath } from "@exodus/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Base64 from "effect/encoding/Base64";
import type { RpcGroup } from "effect/rpc";

import { issueAssetUrl } from "../../../content/media/AssetAccess.ts";
import {
  deletePendingAttachment,
  issueAttachmentUploadUrl,
} from "../../../content/media/AttachmentUpload.ts";
import {
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "../../../content/attachment/attachmentStore.ts";
import { writeManagedAttachmentBytes } from "../../../content/attachment/managedAttachment.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import { parseBase64DataUrl } from "../../../content/attachment/imageMime.ts";
import * as ProjectStore from "../../../workspace/project/store/ProjectStore.ts";
import * as ThreadManagementService from "../../../execution/threads/ThreadManagementService.ts";
import * as ExternalLauncher from "../../../platform/process/externalLauncher.ts";
import * as ManagedProjectFolders from "../../../workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectCloneTracker from "../../../workspace/project/clone/ProjectCloneTracker.ts";
import * as ProjectEnrichmentService from "../../../workspace/project/store/ProjectEnrichmentService.ts";
import { mutateProjectWithClone } from "../../../workspace/project/store/ProjectMutation.ts";
import * as ProjectService from "../../../workspace/project/store/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../../workspace/project/store/RepositoryIdentityResolver.ts";
import * as ServerRuntimeStartup from "../../../host/diagnostics/serverRuntimeStartupPort.ts";
import type * as KnownWorkspaces from "../../../workspace/files/fs/KnownWorkspaces.ts";
import * as TaskFolders from "../../../workspace/files/fs/TaskFolders.ts";
import * as WorkspaceEntries from "../../../workspace/files/fs/WorkspaceEntries.ts";
import type * as EnvironmentAuth from "../../../access/session/EnvironmentAuth.ts";
import {
  verifyHumanReadPrincipal,
  verifyHumanOperatePrincipal,
} from "../../../access/session/HumanPrincipal.ts";
import { workbenchDocuments } from "../../../work/document/workbenchDocuments.ts";
import { workbenchFolder } from "../../../workspace/project/workbenchFolder.ts";
import * as WorkspaceFileSystem from "../../../workspace/files/fs/WorkspaceFileSystem.ts";
import { WorkspaceFileConflictError } from "../../../workspace/files/fs/fileContentRevision.ts";
import * as WorkspaceFolders from "../../../workspace/files/fs/WorkspaceFolders.ts";
import type * as WorkspacePaths from "../../../workspace/files/fs/WorkspacePaths.ts";
import type { ServerProjectWorkspaceRpcGroup } from "../session/rpcSessionSetup.ts";

function unexpectedCompatibilityError(error: never): never {
  throw new Error(`Unhandled compatibility error: ${String(error)}`);
}

const persistChatAttachments = Effect.fn("ws.assets.persistChatAttachments")(function* (input: {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachments: ReadonlyArray<{
    readonly type: "image";
    readonly name: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly dataUrl: string;
  }>;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* Effect.forEach(
    input.attachments.map((attachment, index) => ({ attachment, index })),
    Effect.fn("ws.assets.persistChatAttachment")(function* ({ attachment, index }) {
      const parsed = parseBase64DataUrl(attachment.dataUrl);
      if (parsed === null || parsed.mimeType !== attachment.mimeType.toLowerCase()) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} has an invalid image payload.`,
        });
      }
      const bytes = yield* Effect.fromResult(Base64.decode(parsed.base64)).pipe(
        Effect.mapError(
          (cause) =>
            new PersistChatAttachmentsError({
              message: `Attachment ${attachment.name} is not valid base64.`,
              cause,
            }),
        ),
      );
      if (bytes.byteLength !== attachment.sizeBytes) {
        return yield* new PersistChatAttachmentsError({
          message: `Attachment ${attachment.name} size does not match its payload.`,
        });
      }
      const rawId = createDeterministicAttachmentId(
        input.threadId,
        chatAttachmentStableKey(input.messageId, index, bytes),
      );
      if (rawId === null) {
        return yield* new PersistChatAttachmentsError({
          message: "Could not allocate an attachment identifier.",
        });
      }
      const persisted = {
        type: "image" as const,
        id: ChatAttachmentId.make(rawId),
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      };
      yield* writeManagedAttachmentBytes(
        fileSystem,
        path,
        path.join(config.attachmentsDir, attachmentRelativePath(persisted)!),
        bytes,
      ).pipe(
        Effect.mapError(
          (cause) =>
            new PersistChatAttachmentsError({
              message: `Could not persist attachment ${attachment.name}.`,
              cause,
            }),
        ),
      );
      return persisted;
    }),
    { concurrency: 2 },
  );
});

function projectEntriesFailureContext(error: WorkspaceEntries.WorkspaceEntriesError): {
  readonly failure: ProjectEntriesFailure;
  readonly normalizedCwd?: string;
  readonly timeout?: string;
  readonly detail?: string;
} {
  switch (error._tag) {
    case "WorkspaceRootNotExistsError":
      return {
        failure: "workspace_root_not_found",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootCreateFailedError":
      return {
        failure: "workspace_root_create_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceRootStatFailedError":
      return {
        failure: "workspace_root_stat_failed",
        normalizedCwd: error.normalizedWorkspaceRoot,
        detail: error.phase,
      };
    case "WorkspaceRootNotDirectoryError":
      return {
        failure: "workspace_root_not_directory",
        normalizedCwd: error.normalizedWorkspaceRoot,
      };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "directory_list_failed",
        ...(error.cwd !== undefined ? { normalizedCwd: error.cwd } : {}),
        detail: error.message,
      };
    case "WorkspaceSearchIndexCreateFailed":
      return {
        failure: "search_index_create_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    case "WorkspaceSearchIndexScanTimedOut":
      return {
        failure: "search_index_scan_timed_out",
        normalizedCwd: error.cwd,
        timeout: error.timeout,
      };
    case "WorkspaceSearchIndexSearchFailed":
      return {
        failure: "search_index_search_failed",
        normalizedCwd: error.cwd,
        detail: error.reason,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function filesystemBrowseFailureContext(error: WorkspaceEntries.WorkspaceEntriesBrowseError): {
  readonly failure: FilesystemBrowseFailure;
  readonly parentPath?: string;
  readonly platform?: string;
  readonly pathMissing?: boolean;
} {
  switch (error._tag) {
    case "WorkspaceEntriesWindowsPathUnsupportedError":
      return { failure: "windows_path_unsupported", platform: error.platform };
    case "WorkspaceEntriesCurrentProjectRequiredError":
      return { failure: "current_project_required" };
    case "WorkspaceEntriesReadDirectoryError":
      return {
        failure: "read_directory_failed",
        parentPath: error.parentPath,
        ...(error.pathMissing ? { pathMissing: true } : {}),
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

function projectFileFailureContext(
  error:
    | WorkspaceFileSystem.WorkspaceFileSystemError
    | WorkspaceFileConflictError
    | WorkspacePaths.WorkspacePathOutsideRootError
    | KnownWorkspaces.UnknownWorkspaceError,
): {
  readonly failure: ProjectFileFailure;
  readonly resolvedPath?: string;
  readonly resolvedWorkspaceRoot?: string;
  readonly operation?: ProjectFileOperation;
  readonly operationPath?: string;
  readonly digest?: string;
  readonly mtimeNs?: string;
  readonly byteSize?: number;
  readonly exists?: boolean;
} {
  switch (error._tag) {
    case "WorkspacePathOutsideRootError":
    case "UnknownWorkspaceError":
      return { failure: "workspace_path_outside_root" };
    case "WorkspaceFileSystemOperationError":
      return {
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
      };
    case "WorkspaceFilePathEscapeError":
      return {
        failure: "resolved_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
      };
    case "WorkspacePathNotFileError":
      return { failure: "path_not_file", resolvedPath: error.resolvedPath };
    case "WorkspaceBinaryFileError":
      return { failure: "binary_file", resolvedPath: error.resolvedPath };
    case "WorkspaceFileConflictError":
      return {
        failure: "file_conflict",
        ...(error.digest === null ? {} : { digest: error.digest }),
        ...(error.mtimeNs === null ? {} : { mtimeNs: error.mtimeNs }),
        ...(error.byteSize === null ? {} : { byteSize: error.byteSize }),
        exists: error.exists,
      };
    default:
      return unexpectedCompatibilityError(error);
  }
}

type ProjectWorkspaceHandlers = RpcGroup.HandlersFrom<
  RpcGroup.Rpcs<typeof ServerProjectWorkspaceRpcGroup>
>;

const projectCloneHandlersFor = (deps: {
  readonly projectCloneTracker: ProjectCloneTracker.ProjectCloneTracker["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
  readonly repositoryIdentityResolver: RepositoryIdentityResolver.RepositoryIdentityResolver["Service"];
  readonly projectEnrichment: ProjectEnrichmentService.ProjectEnrichmentService["Service"];
  readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
}) =>
  ({
    [WS_METHODS.projectCloneStart]: (input) =>
      deps.projectCloneTracker.start(input, {
        createProject: (project) =>
          deps.projectService
            .create({
              commandId: CommandId.make(`project-clone-create:${project.projectId}`),
              projectId: project.projectId,
              title: project.title,
              workspaceRoot: project.workspaceRoot,
              createWorkspaceRootIfMissing: true,
            })
            .pipe(
              Effect.asVoid,
              Effect.mapError((cause) =>
                cause._tag === "ProjectConflictError"
                  ? cause
                  : new OrchestrationDispatchCommandError({
                      message: "Failed to create clone project.",
                      cause,
                    }),
              ),
            ),
        onCloned: (project) =>
          deps.repositoryIdentityResolver.resolve(project.workspaceRoot, { refresh: true }).pipe(
            Effect.andThen(
              deps.projectService.update({
                commandId: CommandId.make(`project-clone-done:${project.projectId}`),
                projectId: project.projectId,
              }),
            ),
            Effect.andThen(deps.refreshGitStatus(project.workspaceRoot)),
            // The folder was empty when the project was created, so the cached
            // enrichment says "no repository" and clients cannot group it yet.
            Effect.andThen(deps.projectEnrichment.invalidate([project.workspaceRoot])),
            Effect.andThen(deps.projectEnrichment.request(project.workspaceRoot)),
            Effect.ignoreCause({ log: true }),
          ),
      }),
    [WS_METHODS.projectCloneCancel]: (input) =>
      deps.projectCloneTracker.cancel(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
    [WS_METHODS.projectCloneRetry]: (input) =>
      deps.projectCloneTracker.retry(input.projectId).pipe(Effect.map((applied) => ({ applied }))),
    [WS_METHODS.subscribeProjectClones]: () => deps.projectCloneTracker.stream,
  }) satisfies Pick<
    ProjectWorkspaceHandlers,
    | typeof WS_METHODS.projectCloneStart
    | typeof WS_METHODS.projectCloneCancel
    | typeof WS_METHODS.projectCloneRetry
    | typeof WS_METHODS.subscribeProjectClones
  >;

const workspaceEntryHandlersFor = (
  workspaceEntries: WorkspaceEntries.WorkspaceEntries["Service"],
) =>
  ({
    [WS_METHODS.projectsSearchEntries]: (input) =>
      workspaceEntries.search(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectSearchEntriesError({
              cwd: input.cwd,
              queryLength: input.query.length,
              limit: input.limit,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsSearchContents]: (input) =>
      workspaceEntries.searchContents(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectSearchContentsError({
              cwd: input.cwd,
              queryLength: input.query.length,
              limit: input.limit,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsListEntries]: (input) =>
      workspaceEntries.list(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectListEntriesError({
              ...input,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.projectsListIgnoredFiles]: (input) =>
      workspaceEntries.listIgnoredFiles(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectListEntriesError({
              ...input,
              ...projectEntriesFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.filesystemBrowse]: (input) =>
      workspaceEntries.browse(input).pipe(
        Effect.mapError(
          (cause) =>
            new FilesystemBrowseError({
              ...input,
              ...filesystemBrowseFailureContext(cause),
              cause,
            }),
        ),
      ),
  }) satisfies Pick<
    ProjectWorkspaceHandlers,
    | typeof WS_METHODS.projectsSearchEntries
    | typeof WS_METHODS.projectsSearchContents
    | typeof WS_METHODS.projectsListEntries
    | typeof WS_METHODS.projectsListIgnoredFiles
    | typeof WS_METHODS.filesystemBrowse
  >;

const makeCreateAssetUrlHandler = (deps: {
  readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
  readonly projectCloneTracker: ProjectCloneTracker.ProjectCloneTracker["Service"];
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly projectService: ProjectService.ProjectService["Service"];
}) =>
  /* Request instrumentation already owns the span; keep this helper in that context. */
  Effect.fnUntraced(function* (
    input: Parameters<ProjectWorkspaceHandlers[typeof WS_METHODS.assetsCreateUrl]>[0],
  ) {
    const path = yield* Path.Path;
    if (
      input.resource._tag === "attachment" ||
      input.resource._tag === "native-app-icon" ||
      input.resource._tag === "environment-theme-background" ||
      input.resource._tag === "tool-output-image" ||
      input.resource._tag === SOURCE_CONTROL_MEDIA_ASSET ||
      // A network path is served only from the thread's project, looked up below.
      (input.resource._tag === "media-file" &&
        path.isAbsolute(input.resource.path) &&
        !isNetworkPath(input.resource.path))
    ) {
      return yield* issueAssetUrl({ resource: input.resource });
    }
    if (input.resource._tag === "draft-workspace-file") {
      return yield* issueAssetUrl({
        resource: input.resource,
        workspaceRoot: input.resource.cwd,
      });
    }
    if (input.resource._tag === "project-favicon") {
      const project = yield* deps.projectStore.findActiveByWorkspaceRoot(input.resource.cwd).pipe(
        Effect.mapError(
          (cause) =>
            new AssetWorkspaceContextResolutionError({
              resource: input.resource,
              cause,
            }),
        ),
      );
      if (Option.isNone(project)) {
        return yield* new AssetWorkspaceContextNotFoundError({ resource: input.resource });
      }
      // Clone projects precede their files; clients retry asset URLs after clone completion.
      const clone = yield* deps.projectCloneTracker.get(project.value.projectId);
      return yield* issueAssetUrl({
        resource: input.resource,
        ...(project.value.faviconPath ? { projectFaviconPath: project.value.faviconPath } : {}),
        ...(clone !== null && clone.destinationPath === project.value.workspaceRoot
          ? { projectCheckout: clone.phase === "done" ? "cloned" : "pending" }
          : {}),
      });
    }
    const thread = yield* deps.threadManagement.getThreadRecords(input.resource.threadId, []).pipe(
      Effect.mapError(
        (cause) =>
          new AssetWorkspaceContextResolutionError({
            resource: input.resource,
            cause,
          }),
      ),
    );
    if (thread.thread.projectId === null) {
      return yield* new AssetWorkspaceContextNotFoundError({ resource: input.resource });
    }
    const project = yield* deps.projectService.getById(thread.thread.projectId).pipe(
      Effect.mapError(
        (cause) =>
          new AssetWorkspaceContextResolutionError({
            resource: input.resource,
            cause,
          }),
      ),
    );
    if (Option.isNone(project)) {
      return yield* new AssetWorkspaceContextNotFoundError({ resource: input.resource });
    }
    return yield* issueAssetUrl({
      resource: input.resource,
      workspaceRoot: thread.thread.worktreePath ?? project.value.workspaceRoot,
    });
  });

export const makeProjectWorkspaceHandlers = Effect.fn("ws.handlers.projectWorkspace")(
  function* (deps: {
    readonly currentSession: EnvironmentAuth.AuthenticatedSession;
    readonly refreshGitStatus: (cwd: string) => Effect.Effect<void>;
  }) {
    const threadManagement = yield* ThreadManagementService.ThreadManagementService;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const projectService = yield* ProjectService.ProjectService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const projectCloneTracker = yield* ProjectCloneTracker.ProjectCloneTracker;
    const repositoryIdentityResolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
    const projectEnrichment = yield* ProjectEnrichmentService.ProjectEnrichmentService;
    const externalLauncher = yield* ExternalLauncher.ExternalLauncher;
    const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
    const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const taskFolders = yield* TaskFolders.TaskFolders;
    const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;

    const mutateProject = Effect.fn("ws.projects.mutate")(function* (mutation: ProjectMutation) {
      return yield* mutateProjectWithClone(projectService, projectCloneTracker, mutation);
    });

    const handlers = {
      ...(yield* fileHandlers(deps.currentSession, workspaceFileSystem)),
      ...projectCloneHandlersFor({
        projectCloneTracker,
        projectService,
        repositoryIdentityResolver,
        projectEnrichment,
        refreshGitStatus: deps.refreshGitStatus,
      }),
      [WS_METHODS.projectsEnsureScratch]: () =>
        managedFolders.ensureScratchRoot.pipe(
          Effect.map((scratchRoot) => ({ projectId: null, scratchRoot })),
          Effect.mapError(
            (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
          ),
        ),
      [WS_METHODS.projectsCreateNew]: (input) =>
        managedFolders
          .createNamedProject(input)
          .pipe(
            Effect.mapError(
              (cause) => new OrchestrationDispatchCommandError({ message: cause.message, cause }),
            ),
          ),
      ...workspaceEntryHandlersFor(workspaceEntries),
      [WS_METHODS.projectsMutate]: (mutation) =>
        startup.enqueueCommand(mutateProject(mutation)).pipe(
          Effect.mapError(
            (cause) =>
              new ProjectMutationError({
                commandId: mutation.commandId,
                message:
                  cause._tag === "ProjectNotEmptyError" || cause._tag === "ProjectInvalidError"
                    ? cause.message
                    : "Failed to mutate project.",
                cause,
              }),
          ),
        ),
      [WS_METHODS.shellOpenInEditor]: (input) => externalLauncher.launchEditor(input),
      [WS_METHODS.filesystemGetMetadata]: (input) => workspaceFileSystem.getMetadata(input),
      [WS_METHODS.workspaceListFolders]: (input) => workspaceFolders.list(input),
      [WS_METHODS.workspaceScanFolders]: (input) => workspaceFolders.scan(input),
      [WS_METHODS.workspaceTaskFolder]: (input) =>
        taskFolders.find(input.worktreePath).pipe(Effect.map((taskFolder) => ({ taskFolder }))),
      [WS_METHODS.workspaceAddTaskFolderRepository]: (input) => taskFolders.addRepository(input),
      [WS_METHODS.attachmentsCreateUploadUrl]: (input) => issueAttachmentUploadUrl(input),
      [WS_METHODS.attachmentsDelete]: (input) => deletePendingAttachment(input.attachmentId),
      [WS_METHODS.assetsCreateUrl]: makeCreateAssetUrlHandler({
        projectStore,
        projectCloneTracker,
        threadManagement,
        projectService,
      }),
      [WS_METHODS.assetsPersistChatAttachments]: (input) =>
        persistChatAttachments(input).pipe(Effect.map((attachments) => ({ attachments }))),
    } satisfies ProjectWorkspaceHandlers;

    return handlers;
  },
);

const fileHandlers = Effect.fn("ws.handlers.files")(function* (
  currentSession: EnvironmentAuth.AuthenticatedSession,
  workspaceFileSystem: WorkspaceFileSystem.WorkspaceFileSystem["Service"],
) {
  const documentContext =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof workbenchDocuments>
        | ReturnType<typeof workbenchFolder>
        | ReturnType<typeof transferDocument>
      >
    >();
  return {
    [WS_METHODS.projectsReadFile]: (input) =>
      workspaceFileSystem.readFile(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectReadFileError({
              ...input,
              ...projectFileFailureContext(cause),
              cause,
            }),
        ),
      ),
    [WS_METHODS.workbenchFolder]: (input) => {
      const verify =
        input.action === "inspect" ? verifyHumanReadPrincipal : verifyHumanOperatePrincipal;
      if (!verify(currentSession)) return Effect.succeed({ kind: "denied" } as const);
      return workbenchFolder(currentSession.sessionId, input).pipe(Effect.provide(documentContext));
    },
    [WS_METHODS.workbenchDocuments]: (input) => {
      const verify = ["list", "read", "delivery", "history", "version", "locate"].includes(
        input.action,
      )
        ? verifyHumanReadPrincipal
        : verifyHumanOperatePrincipal;
      const principal = verify(currentSession);
      if (!principal) return Effect.succeed({ kind: "denied" } as const);
      if ("document" in input || input.action === "unpack")
        return transferDocument(input).pipe(Effect.provide(documentContext));
      return workbenchDocuments(input, principal).pipe(Effect.provide(documentContext));
    },
    [WS_METHODS.projectsWriteFile]: (input) =>
      workspaceFileSystem.writeFile(input).pipe(
        Effect.mapError(
          (cause) =>
            new ProjectWriteFileError({
              cwd: input.cwd,
              relativePath: input.relativePath,
              ...projectFileFailureContext(cause),
              cause,
            }),
        ),
      ),
  } satisfies Pick<
    RpcGroup.HandlersFrom<RpcGroup.Rpcs<typeof ServerProjectWorkspaceRpcGroup>>,
    | typeof WS_METHODS.projectsReadFile
    | typeof WS_METHODS.projectsWriteFile
    | typeof WS_METHODS.workbenchDocuments
    | typeof WS_METHODS.workbenchFolder
  >;
});
