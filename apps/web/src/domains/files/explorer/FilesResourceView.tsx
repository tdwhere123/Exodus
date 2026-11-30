import { useAtomValue } from "@effect/atom-react";
import {
  makeForkStopRunEnvelope,
  makeMainStopRunEnvelope,
  makeStopRoomMemberRunEnvelope,
} from "@exodus/client-runtime/conversation";
import { threadRuntimeIsActive } from "@exodus/client-runtime/execution";
import { makeCancelWorkEnvelope } from "@exodus/client-runtime/work";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { EnvironmentId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useState } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { createProjectFileEditorIo } from "~/domains/editing/projectFileEditorIo";
import {
  useProjectEntriesQuery,
  useProjectFileQuery,
} from "~/domains/files/preview-core/state/projectFilesQueryState";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useThreadShellsForProjectRefs } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { environmentProjects } from "~/state/projects";
import { useEnvironmentThread } from "~/state/threads";
import { FilesExplorerWorkspace } from "./FilesExplorerWorkspace";
import { FilesMermaidDiagram } from "./FilesMermaidDiagram";
import {
  insertFileReferenceIntoDraft,
  normalizeExplorerPath,
  resolveFileAvailabilityStatus,
  resolveFilePreviewMode,
} from "./fileExplorerProjection";
import { resolveProjectActiveWriter, type ThreadRunActivityHint } from "./fileExplorerWriter";

const EMPTY_PROJECT_ATOM: Atom.Atom<EnvironmentProject | null> = Atom.make(null);
const FALLBACK_ENVIRONMENT_ID = EnvironmentId.make("local");

export default function FilesResourceView({ resource, container: _container }: ViewProps<"file">) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: true });

  const projectAtom =
    environmentId === null
      ? EMPTY_PROJECT_ATOM
      : environmentProjects.projectAtom({ environmentId, projectId: resource.projectId });
  const project = useAtomValue(projectAtom);

  const fileAccess = useFilesystemReadAccess(environmentId);
  const { state: domainState } = useExodusDomainProjection(environmentId);
  const projectShells = useThreadShellsForProjectRefs(
    environmentId === null ? [] : [{ environmentId, projectId: resource.projectId }],
  );

  const initialPath = normalizeExplorerPath(resource.path);
  const [selectedState, setSelectedState] = useState<{
    readonly resourcePath: string;
    readonly currentPath: string;
  }>({ resourcePath: initialPath, currentPath: initialPath });
  const selectedPath =
    selectedState.resourcePath === initialPath ? selectedState.currentPath : initialPath;

  const hasProject = project !== null;
  const isScratchProject = Boolean(project?.isScratch);
  const canQueryProject =
    environmentId !== null && hasProject && !isScratchProject && fileAccess.canReadFiles;
  const cwd = project?.workspaceRoot ?? "";
  const queryEnvironmentId = environmentId ?? FALLBACK_ENVIRONMENT_ID;

  const entriesQuery = useProjectEntriesQuery(queryEnvironmentId, canQueryProject ? cwd : "");
  const previewMode = selectedPath ? resolveFilePreviewMode(selectedPath) : null;
  const isBinaryLike =
    previewMode !== null &&
    (previewMode.mode === "media" ||
      previewMode.mode === "document" ||
      previewMode.mode === "binary");

  const fileQuery = useProjectFileQuery(
    queryEnvironmentId,
    canQueryProject ? cwd : "",
    selectedPath,
    canQueryProject && selectedPath.length > 0,
  );
  const draftWorkspaceResource =
    isBinaryLike && canQueryProject && selectedPath.length > 0
      ? ({
          _tag: "draft-workspace-file",
          cwd,
          path: selectedPath,
        } as const)
      : null;
  const assetUrlState = useAssetUrlState(environmentId, draftWorkspaceResource);

  const [changeTracker, setChangeTracker] = useState<{
    readonly path: string;
    readonly acknowledgedContents: string | null;
    readonly externallyChanged: boolean;
  }>({
    path: selectedPath,
    acknowledgedContents: fileQuery.data?.contents ?? null,
    externallyChanged: false,
  });

  const currentContents = fileQuery.data?.contents ?? null;
  if (changeTracker.path !== selectedPath) {
    setChangeTracker({
      path: selectedPath,
      acknowledgedContents: currentContents,
      externallyChanged: false,
    });
  } else if (
    currentContents !== null &&
    changeTracker.acknowledgedContents === null &&
    !changeTracker.externallyChanged
  ) {
    setChangeTracker({
      path: selectedPath,
      acknowledgedContents: currentContents,
      externallyChanged: false,
    });
  } else if (
    currentContents !== null &&
    changeTracker.acknowledgedContents !== null &&
    currentContents !== changeTracker.acknowledgedContents &&
    !changeTracker.externallyChanged
  ) {
    setChangeTracker({
      path: selectedPath,
      acknowledgedContents: changeTracker.acknowledgedContents,
      externallyChanged: true,
    });
  }

  const activeThreadRuns = new Map<ThreadId, ThreadRunActivityHint>();
  for (const shell of projectShells) {
    if (!threadRuntimeIsActive(shell.runtime) || !shell.runtime?.activeRunId) continue;
    activeThreadRuns.set(shell.id, {
      threadId: shell.id,
      activeRunId: shell.runtime.activeRunId,
    });
  }

  const activeCandidate = resolveProjectActiveWriter({
    projectId: project?.id ?? resource.projectId,
    domainState,
    activeThreadRuns,
  });
  const activeThreadState = useEnvironmentThread(environmentId, activeCandidate?.threadId ?? null);
  const activeThreadProjection = Option.getOrUndefined(activeThreadState.data);
  if (
    activeCandidate &&
    activeCandidate.threadId !== null &&
    activeThreadRuns.has(activeCandidate.threadId) &&
    activeThreadProjection
  ) {
    const activeRunId = activeThreadRuns.get(activeCandidate.threadId)!.activeRunId;
    const runRecord = activeThreadProjection.runs.find((run) => run.id === activeRunId);
    if (runRecord?.activeAttemptId) {
      activeThreadRuns.set(activeCandidate.threadId, {
        threadId: activeCandidate.threadId,
        activeRunId,
        runAttemptVersion: runRecord.activeAttemptId,
      });
    }
  }

  const resolvedWriter = resolveProjectActiveWriter({
    projectId: project?.id ?? resource.projectId,
    domainState,
    activeThreadRuns,
  });

  const projectAccessRevoked =
    (environmentId !== null && !fileAccess.isPending && !fileAccess.canReadFiles) ||
    fileQuery.readError?.failure === "workspace_path_outside_root" ||
    fileQuery.readError?.failure === "resolved_path_outside_root";

  const fileStatus = resolveFileAvailabilityStatus({
    hasProject,
    isScratchProject,
    projectAccessRevoked,
    selectedPath,
    isMissing:
      fileQuery.error !== null && fileQuery.readError?.failure === undefined && !fileQuery.data,
    readFailure: fileQuery.readError?.failure ?? null,
    externallyChanged: changeTracker.externallyChanged,
  });

  const handleReloadFile = () => {
    setChangeTracker({
      path: selectedPath,
      acknowledgedContents: fileQuery.data?.contents ?? null,
      externallyChanged: false,
    });
    fileQuery.refresh();
  };

  const handleStopWriter = () => {
    if (!environmentId || !resolvedWriter?.stopTarget) return;
    const target = resolvedWriter.stopTarget;
    const requestId = newExodusRequestId();
    if (target.kind === "work") {
      void dispatchCommand(
        environmentId,
        makeCancelWorkEnvelope({
          requestId,
          workItemId: target.workItemId,
          expectedVersion: target.version,
        }),
      );
      return;
    }
    if (target.kind === "main") {
      void dispatchCommand(
        environmentId,
        makeMainStopRunEnvelope({
          requestId,
          botId: target.botId,
          runId: target.runId,
          runAttemptVersion: target.runAttemptVersion,
        }),
      );
      return;
    }
    if (target.kind === "fork") {
      void dispatchCommand(
        environmentId,
        makeForkStopRunEnvelope({
          requestId,
          forkConversationId: target.forkConversationId,
          runId: target.runId,
          expectedVersion: target.expectedVersion,
        }),
      );
      return;
    }
    void dispatchCommand(
      environmentId,
      makeStopRoomMemberRunEnvelope({
        requestId,
        roomId: target.roomId,
        botId: target.botId,
        runId: target.runId,
        ...(target.runAttemptVersion === undefined
          ? {}
          : { runAttemptVersion: target.runAttemptVersion }),
      }),
    );
  };

  const isBinaryReadSentinel = fileQuery.readError?.failure === "binary_file";
  const resolvedFileError = projectAccessRevoked
    ? (fileAccess.error ?? gt("This connection cannot read project files."))
    : isBinaryReadSentinel
      ? null
      : fileQuery.error;
  const resolvedAssetSrc = assetUrlState._tag === "Success" ? assetUrlState.url : null;

  return (
    <FilesExplorerWorkspace
      entries={canQueryProject ? (entriesQuery.data?.entries ?? []) : []}
      entriesLoading={canQueryProject ? entriesQuery.isPending : false}
      entriesError={canQueryProject ? entriesQuery.error : null}
      selectedPath={selectedPath.length > 0 ? selectedPath : null}
      fileStatus={fileStatus}
      fileLoading={
        canQueryProject &&
        (fileQuery.isPending ||
          (isBinaryLike && fileStatus === "ready" && assetUrlState._tag === "Loading"))
      }
      fileError={resolvedFileError}
      projectName={project?.title ?? null}
      environmentId={environmentId}
      projectId={project?.id ?? resource.projectId}
      cwd={canQueryProject ? cwd : null}
      previewContent={
        fileQuery.data || isBinaryLike
          ? {
              text: fileQuery.data?.contents ?? null,
              truncated: Boolean(fileQuery.data?.truncated),
              ...(fileQuery.data?.byteLength !== undefined
                ? { byteLength: fileQuery.data.byteLength }
                : {}),
              ...(resolvedAssetSrc !== null ? { assetSrc: resolvedAssetSrc } : {}),
              ...(draftWorkspaceResource !== null ? { resource: draftWorkspaceResource } : {}),
            }
          : null
      }
      activeWriter={resolvedWriter?.writer ?? null}
      {...(resolvedWriter ? { activeWriterId: resolvedWriter.writerId } : {})}
      {...(resource.revealLine !== undefined ? { revealLine: resource.revealLine } : {})}
      {...(environmentId ? { editorIo: createProjectFileEditorIo(environmentId) } : {})}
      renderMermaid={({ source, onExpand }) => (
        <FilesMermaidDiagram source={source} onExpand={onExpand} />
      )}
      onSelectFile={(nextPath) => {
        setSelectedState({
          resourcePath: initialPath,
          currentPath: normalizeExplorerPath(nextPath),
        });
      }}
      onRefresh={() => {
        entriesQuery.refresh();
        fileQuery.refresh();
      }}
      onReloadFile={handleReloadFile}
      onReferenceInChat={(payload) => {
        insertFileReferenceIntoDraft(defaultInteractionTargetStore, {
          projectId: payload.resource.projectId,
          path: payload.resource.path,
          ...(payload.resource.revealLine !== undefined
            ? { revealLine: payload.resource.revealLine }
            : {}),
          label: payload.citation.label,
          excerpt: payload.citation.excerpt,
        });
      }}
      {...(resolvedWriter?.stopTarget ? { onStopWriter: handleStopWriter } : {})}
    />
  );
}
