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
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { defaultSpaceStore } from "~/space/spaceStore";
import { isProjectFilesRootPath, type ViewProps } from "~/space/viewRegistry";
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
import { FilesWorkspaceTools } from "./FilesWorkspaceTools";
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

  const initialPath = isProjectFilesRootPath(resource.path)
    ? ""
    : normalizeExplorerPath(resource.path);
  const [selectedState, setSelectedState] = useState<{
    readonly resourcePath: string;
    readonly currentPath: string;
  }>({ resourcePath: initialPath, currentPath: initialPath });
  const explicitSelectedPath =
    selectedState.resourcePath === initialPath ? selectedState.currentPath : initialPath;

  const hasProject = project !== null;
  const isScratchProject = Boolean(project?.isScratch);
  const canQueryProject =
    environmentId !== null && hasProject && !isScratchProject && fileAccess.canReadFiles;
  const cwd = project?.workspaceRoot ?? "";
  const queryEnvironmentId = environmentId ?? FALLBACK_ENVIRONMENT_ID;

  const entriesQuery = useProjectEntriesQuery(queryEnvironmentId, canQueryProject ? cwd : "");
  const entries = canQueryProject ? (entriesQuery.data?.entries ?? []) : [];

  const fallbackRootPath = (() => {
    if (explicitSelectedPath.length > 0 || initialPath.length > 0 || entries.length === 0) {
      return "";
    }
    const readmeEntry = entries.find(
      (entry) =>
        entry.kind === "file" && normalizeExplorerPath(entry.path).toLowerCase() === "readme.md",
    );
    if (readmeEntry) return normalizeExplorerPath(readmeEntry.path);
    const firstVisibleFile = entries.find((entry) => entry.kind === "file" && !entry.ignored);
    if (firstVisibleFile) return normalizeExplorerPath(firstVisibleFile.path);
    const firstFile = entries.find((entry) => entry.kind === "file");
    return firstFile ? normalizeExplorerPath(firstFile.path) : "";
  })();

  const selectedPath = explicitSelectedPath || fallbackRootPath;
  const effectiveRevealLine =
    initialPath.length > 0 && selectedPath === initialPath ? resource.revealLine : undefined;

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

  const syncSavedTabResource = (nextPath: string) => {
    const currentKey = resourceRefIdentityKey(resource);
    const nextResource = { kind: "file" as const, projectId: resource.projectId, path: nextPath };
    const nextKey = resourceRefIdentityKey(nextResource);
    if (currentKey === nextKey) return;
    const snapshot = defaultSpaceStore.getSnapshot();
    if (snapshot.temporaryStack.length > 0) return;
    const hasMatchInSaved = snapshot.activeSpace.saved.resources.panes.some((pane) =>
      pane.views.some((view) => view.identityKey === currentKey),
    );
    if (!hasMatchInSaved) return;
    const targetAlreadyOpen = snapshot.activeSpace.saved.resources.panes.some((pane) =>
      pane.views.some((view) => view.identityKey === nextKey),
    );
    if (targetAlreadyOpen) return;
    defaultSpaceStore.updateSavedLayout((layout) => {
      const updatePane = (pane: (typeof layout.resources.panes)[number]) => {
        if (!pane.views.some((view) => view.identityKey === currentKey)) return pane;
        return {
          ...pane,
          activeKey: pane.activeKey === currentKey ? nextKey : pane.activeKey,
          views: pane.views.map((view) =>
            view.identityKey === currentKey
              ? {
                  ...view,
                  identityKey: nextKey,
                  persistenceKey: nextKey,
                  resource: nextResource,
                }
              : view,
          ),
        };
      };
      const nextPanes: typeof layout.resources.panes =
        layout.resources.panes.length === 2
          ? [updatePane(layout.resources.panes[0]), updatePane(layout.resources.panes[1])]
          : [updatePane(layout.resources.panes[0])];
      return {
        ...layout,
        resources: {
          ...layout.resources,
          panes: nextPanes,
        },
      };
    });
  };

  return (
    <FilesExplorerWorkspace
      entries={entries}
      entriesLoading={canQueryProject ? entriesQuery.isPending : false}
      entriesError={canQueryProject ? entriesQuery.error : null}
      selectedPath={selectedPath.length > 0 ? selectedPath : null}
      fileStatus={fileStatus}
      fileLoading={
        canQueryProject &&
        selectedPath.length > 0 &&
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
      {...(effectiveRevealLine !== undefined ? { revealLine: effectiveRevealLine } : {})}
      {...(environmentId ? { editorIo: createProjectFileEditorIo(environmentId) } : {})}
      renderMermaid={({ source, onExpand }) => (
        <FilesMermaidDiagram source={source} onExpand={onExpand} />
      )}
      onSelectFile={(nextPath) => {
        const normalized = normalizeExplorerPath(nextPath);
        setSelectedState({
          resourcePath: initialPath,
          currentPath: normalized,
        });
        if (normalized.length > 0) {
          syncSavedTabResource(normalized);
        }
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
      sidebarExtra={
        canQueryProject && environmentId !== null && project ? (
          <FilesWorkspaceTools
            environmentId={environmentId}
            projectId={project.id}
            cwd={cwd}
            selectedPath={explicitSelectedPath || fallbackRootPath}
            threadId={projectShells[0]?.id ?? null}
            onSelectFile={(path) => {
              const normalized = normalizeExplorerPath(path);
              setSelectedState({ resourcePath: initialPath, currentPath: normalized });
            }}
          />
        ) : null
      }
    />
  );
}

export { default as ArtifactResourceView } from "../artifact/ArtifactResourceView";
