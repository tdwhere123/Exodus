import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@exodus/client-runtime/workspace";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { useContext, useRef, useState } from "react";
import { withUiCleanup } from "~/ui/withUiCleanup";
import { useAssetUrlState } from "~/assets/assetUrls";
import { createProjectFileEditorIo } from "~/domains/editing/projectFileEditorIo";
import { isFileDraftBlocked } from "~/domains/editing/ProjectFileEditor";
import {
  getProjectFileQueryAtom,
  useProjectEntriesQuery,
  useProjectFileQuery,
} from "~/domains/files/preview-core/state/projectFilesQueryState";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { findViewLocation, resourcePanes } from "~/space/spaceLayout";
import { replaceViewResource } from "~/space/layout/resourceTree";
import { SpaceStoreContext } from "~/space/spaceStore";
import { isProjectFilesRootPath, type ViewProps } from "~/space/viewRegistry";
import { useThreadShellsForProjectRefs } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { environmentProjects } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  useDraftProposalSnapshot,
  useWriterLeaseSnapshot,
  workspaceCollaboration,
} from "~/environments/workspace/collaboration";
import { selectDraftForFile } from "~/domains/files/writer-status/DraftProposalReview";
import { FilesExplorerWorkspace } from "./FilesExplorerWorkspace";
import { FilesWorkspaceTools } from "./FilesWorkspaceTools";
import { FilesMermaidDiagram } from "./FilesMermaidDiagram";
import {
  insertFileReferenceIntoDraft,
  normalizeExplorerPath,
  resolveFileAvailabilityStatus,
  resolveFilePreviewMode,
} from "./fileExplorerProjection";
import { leasedRelativePaths, resolveFileWriter } from "./fileExplorerWriter";
import { followNarrowFileTreeFocus } from "./fileTreeFocus";

const EMPTY_PROJECT_ATOM: Atom.Atom<EnvironmentProject | null> = Atom.make(null);
const FALLBACK_ENVIRONMENT_ID = EnvironmentId.make("local");

export default function FilesResourceView({ resource, container: _container }: ViewProps<"file">) {
  const store = useContext(SpaceStoreContext);
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const interruptTakeover = useAtomCommand(workspaceCollaboration.interruptTakeover, {
    reportFailure: true,
  });
  const reviewDraft = useAtomCommand(workspaceCollaboration.reviewDraftProposal, {
    reportFailure: true,
  });

  const projectAtom =
    environmentId === null
      ? EMPTY_PROJECT_ATOM
      : environmentProjects.projectAtom({ environmentId, projectId: resource.projectId });
  const project = useAtomValue(projectAtom);

  const fileAccess = useFilesystemReadAccess(environmentId);
  const { state: domainState } = useExodusDomainProjection(environmentId, [
    "bots",
    "bindings",
    "conversations",
    "workItems",
    "workAttempts",
  ]);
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

  const hasProject = project !== null && !project.isScratch;
  const canQueryProject = environmentId !== null && hasProject && fileAccess.canReadFiles;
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
    undefined,
    true,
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
    readonly ownWrite?: {
      readonly environmentId: EnvironmentId;
      readonly cwd: string;
      readonly contents: string;
    };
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
    changeTracker.ownWrite &&
    changeTracker.ownWrite.environmentId === environmentId &&
    changeTracker.ownWrite.cwd === cwd &&
    currentContents === changeTracker.ownWrite.contents
  ) {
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

  // The editor writes through a separate RPC. Invalidate only the acknowledged file's
  // preview, and recognize that exact version as our own edit rather than an external change.
  const editorIo = (() => {
    if (environmentId === null) return null;
    const io = createProjectFileEditorIo(environmentId);
    const writeFile: typeof io.writeFile = async (input) => {
      const result = await io.writeFile(input);
      setChangeTracker((tracker) =>
        tracker.path === input.relativePath
          ? { ...tracker, ownWrite: { environmentId, cwd: input.cwd, contents: input.contents } }
          : tracker,
      );
      appAtomRegistry.refresh(
        getProjectFileQueryAtom(environmentId, input.cwd, input.relativePath, true),
      );
      return result;
    };
    return { ...io, writeFile };
  })();

  const leaseSnapshot = useWriterLeaseSnapshot(environmentId);
  const draftSnapshot = useDraftProposalSnapshot(environmentId);
  const projectId = project?.id ?? resource.projectId;
  const resolvedWriter = resolveFileWriter({
    leases: leaseSnapshot === null ? null : leaseSnapshot.leases,
    projectId,
    relativePath: selectedPath.length > 0 ? selectedPath : null,
    workspaceCwd: cwd,
    domainState,
  });
  const leasedPaths = leasedRelativePaths(
    leaseSnapshot === null ? null : leaseSnapshot.leases,
    projectId,
    cwd,
  );
  const draftProposal = selectDraftForFile(
    draftSnapshot === null ? null : draftSnapshot.proposals,
    projectId,
    selectedPath.length > 0 ? selectedPath : null,
  );
  const [reloadToken, setReloadToken] = useState(0);
  const takeoverPending = useRef(false);

  const projectAccessRevoked =
    (environmentId !== null && !fileAccess.isPending && !fileAccess.canReadFiles) ||
    fileQuery.readError?.failure === "workspace_path_outside_root" ||
    fileQuery.readError?.failure === "resolved_path_outside_root";

  const fileStatus = resolveFileAvailabilityStatus({
    hasProject,
    projectAccessRevoked,
    selectedPath,
    isMissing:
      fileQuery.error !== null && fileQuery.readError?.failure === undefined && !fileQuery.data,
    readFailure: fileQuery.readError?.failure ?? null,
    externallyChanged: changeTracker.externallyChanged,
  });

  const handleReloadFile = () => {
    setReloadToken((token) => token + 1);
    setChangeTracker({
      path: selectedPath,
      acknowledgedContents: fileQuery.data?.contents ?? null,
      externallyChanged: false,
    });
    fileQuery.refresh();
  };

  const handleTakeover = async () => {
    if (
      environmentId === null ||
      resolvedWriter?.botId == null ||
      cwd.length === 0 ||
      selectedPath.length === 0 ||
      takeoverPending.current
    ) {
      return false;
    }
    const { botId, expectedWriter } = resolvedWriter;
    takeoverPending.current = true;
    return withUiCleanup(
      async () => {
        const result = await interruptTakeover({
          environmentId,
          input: {
            botId,
            expectedWriter,
            resource: {
              kind: "workspace_file",
              projectId,
              relativePath: selectedPath,
              cwd,
            },
          },
        });
        if (result._tag !== "Success") return false;
        if (!result.value.released) {
          appAtomRegistry.refresh(
            workspaceCollaboration.writerLeases({ environmentId, input: {} }),
          );
          return false;
        }
        handleReloadFile();
        return true;
      },
      () => {
        takeoverPending.current = false;
      },
    );
  };

  const handleReviewDraft = (proposalId: string, decision: "apply" | "reject") => {
    if (environmentId === null) return;
    if (
      decision === "apply" &&
      isFileDraftBlocked({
        environmentId,
        projectId,
        cwd,
        relativePath: selectedPath,
        io: editorIo ?? undefined,
      })
    )
      return;
    void reviewDraft({ environmentId, input: { proposalId, decision } }).then((result) => {
      if (result._tag !== "Success") return;
      if (decision === "apply" && result.value.status === "applied") {
        handleReloadFile();
      }
    });
  };

  const isBinaryReadSentinel = fileQuery.readError?.failure === "binary_file";
  const resolvedFileError = projectAccessRevoked
    ? (fileAccess.error ?? gt("This connection cannot read project files."))
    : isBinaryReadSentinel && isBinaryLike
      ? null
      : fileQuery.error;
  const resolvedAssetSrc = assetUrlState._tag === "Success" ? assetUrlState.url : null;

  const syncSavedTabResource = (nextPath: string, narrowDisclosure?: HTMLButtonElement) => {
    const currentKey = resourceRefIdentityKey(resource);
    const nextResource = { kind: "file" as const, projectId: resource.projectId, path: nextPath };
    const nextKey = resourceRefIdentityKey(nextResource);
    if (currentKey === nextKey) return;
    const snapshot = store.getSnapshot();
    if (snapshot.temporaryStack.length > 0) return;
    const hasMatchInSaved = resourcePanes(snapshot.activeSpace.saved.resources).some((pane) =>
      pane.views.some((view) => view.identityKey === currentKey),
    );
    if (!hasMatchInSaved) return;
    const targetAlreadyOpen = resourcePanes(snapshot.activeSpace.saved.resources).some((pane) =>
      pane.views.some((view) => view.identityKey === nextKey),
    );
    if (targetAlreadyOpen) return;
    if (narrowDisclosure) followNarrowFileTreeFocus(narrowDisclosure, nextKey);
    store.updateSavedLayout((layout) => replaceViewResource(layout, currentKey, nextResource));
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
        fileQuery.data || isBinaryLike || isBinaryReadSentinel
          ? {
              text: isBinaryReadSentinel ? null : (fileQuery.data?.contents ?? null),
              ...(isBinaryReadSentinel
                ? { readOnly: "binary" as const }
                : fileQuery.data?.previewEncoding
                  ? { readOnly: fileQuery.data.previewEncoding }
                  : {}),
              ...(fileQuery.data?.digest ? { digest: fileQuery.data.digest } : {}),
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
      leasedPaths={leasedPaths}
      reloadToken={reloadToken}
      draftProposal={draftProposal}
      {...(resolvedWriter?.botId ? { onTakeover: handleTakeover } : {})}
      {...(draftProposal ? { onReviewDraft: handleReviewDraft } : {})}
      {...(effectiveRevealLine !== undefined ? { revealLine: effectiveRevealLine } : {})}
      {...(editorIo ? { editorIo } : {})}
      renderMermaid={({ source, onExpand }) => (
        <FilesMermaidDiagram source={source} onExpand={onExpand} />
      )}
      onSelectFile={(nextPath, narrowDisclosure) => {
        const normalized = normalizeExplorerPath(nextPath);
        setSelectedState({
          resourcePath: initialPath,
          currentPath: normalized,
        });
        if (normalized.length > 0) {
          syncSavedTabResource(normalized, narrowDisclosure);
        }
      }}
      {...(canQueryProject
        ? {
            onOpenInNewTab: (nextPath: string) => {
              const normalized = normalizeExplorerPath(nextPath);
              if (!normalized) return;
              // Promote the current preview's actual path before opening alongside it.
              if (selectedPath) syncSavedTabResource(selectedPath);
              const anchor = {
                kind: "file" as const,
                projectId: resource.projectId,
                path: selectedPath || resource.path,
              };
              const anchorKey = resourceRefIdentityKey(anchor);
              const layout = store.getSnapshot().effectiveLayout;
              store.openViewInPane(
                { ...anchor, path: normalized },
                {
                  container: "resources",
                  alongsideIdentityKey: findViewLocation(layout, anchorKey)
                    ? anchorKey
                    : resourceRefIdentityKey(resource),
                },
              );
            },
          }
        : {})}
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
export { default as DailyFilesView } from "../daily/DailyFilesView";
export { useExactDelivery } from "../daily/MessageDocument";
