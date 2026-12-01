import { T, useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";
import { createEnvironmentRpcQueryAtomFamily } from "@exodus/client-runtime/transport/rpc";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { DiffScope } from "@exodus/contracts/protocol/resource-ref";

import { connectionAtomRuntime } from "~/connection/runtime";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useAllEnvironmentProjectSnapshotsReady, useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusDomainProjection } from "~/state/exodus";
import { useEnvironmentQuery } from "~/state/query";
import { reviewEnvironment } from "~/state/review";
import { vcsEnvironment } from "~/state/vcs";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import { observeResize } from "~/ui/dom/observeResize";

import { DiffSurface } from "../diff-surface/DiffSurface";
import type {
  DiffSurfaceFile,
  DiffSurfaceNavigation,
  DiffSurfaceViewMode,
} from "../diff-surface/diffSurfaceTypes";
import {
  appendReferenceToActiveTargetDraft,
  formatChatFileReference,
  resolveGitProjectScope,
  resolveTurnRangeThreadId,
} from "./gitProjection";
import { mapReviewSourceToDiffFiles, mapTurnDiffToDiffFiles } from "./gitDiffMapping";

const NARROW_NAVIGATION_BREAKPOINT_PX = 620;

const turnDiffQueryAtom = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:execution:turn-diff",
  tag: ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
});

export interface ConnectedDiffViewProps extends ViewProps<"diff"> {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly files?: ReadonlyArray<DiffSurfaceFile> | undefined;
  readonly navigation?: DiffSurfaceNavigation | undefined;
  readonly defaultViewMode?: DiffSurfaceViewMode | undefined;
  readonly defaultWrapLines?: boolean | undefined;
  readonly interactionStore?:
    | Pick<InteractionTargetStore, "getActiveTarget" | "getDraft" | "setDraftText">
    | undefined;
  readonly spaceStore?: Pick<SpaceStore, "openResourceInTemporaryLayer"> | undefined;
  readonly onOpenFile?: ((filePath: string) => void) | undefined;
}

function formatDiffErrorDetail(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  return fallback;
}

function copyPathToClipboard(filePath: string): void {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return;
  }
  void navigator.clipboard.writeText(filePath);
}

function scopeEmptyCopy(scope: DiffScope) {
  switch (scope.kind) {
    case "working_tree":
      return {
        title: <T>No uncommitted changes</T>,
        description: <T>The working tree matches the latest commit.</T>,
      };
    case "branch_range":
      return {
        title: <T>No branch changes</T>,
        description: <T>This branch has no file changes relative to its base reference.</T>,
      };
    case "commit":
      return {
        title: <T>No changes in commit</T>,
        description: <T>This commit recorded no file modifications.</T>,
      };
    case "turn_range":
      return {
        title: <T>No file changes in turn</T>,
        description: <T>No tracked repository files were modified in this turn range.</T>,
      };
  }
}

export function ConnectedDiffView(props: ConnectedDiffViewProps) {
  const gt = useGT();
  const resolveMessages = useMessages();
  const { theme, attachTheme } = useSurfaceTheme();
  const projects = useProjects();
  const projectsReady = useAllEnvironmentProjectSnapshotsReady();
  const primaryEnvironmentId = usePrimaryEnvironmentId();

  const interactionStore = props.interactionStore ?? defaultInteractionTargetStore;
  const spaceStore = props.spaceStore ?? defaultSpaceStore;

  const hasExplicitFiles = props.files !== undefined;
  const projectScope = resolveGitProjectScope({
    projectId: props.resource.projectId,
    projects,
    projectsReady,
    environmentId: props.environmentId ?? primaryEnvironmentId,
  });

  const readyEnvId =
    !hasExplicitFiles && projectScope.status === "ready" ? projectScope.environmentId : null;
  const readyCwd = !hasExplicitFiles && projectScope.status === "ready" ? projectScope.cwd : null;
  const readyProject = projectScope.status === "ready" ? projectScope.project : null;

  const { scope } = props.resource;
  const isTurnRangeScope = scope.kind === "turn_range";

  const domainProjection = useExodusDomainProjection(isTurnRangeScope ? readyEnvId : null);

  const [containerElement, setContainerElement] = useState<HTMLDivElement | null>(null);
  const [isNarrowWidth, setIsNarrowWidth] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- observes container width via observeResize to switch between rail and inline header navigation
  useEffect(() => {
    if (!containerElement) {
      return;
    }
    const updateWidth = (width: number) => {
      if (width > 0) {
        setIsNarrowWidth(width < NARROW_NAVIGATION_BREAKPOINT_PX);
      }
    };
    updateWidth(containerElement.getBoundingClientRect().width);
    return observeResize(containerElement, (entries) => {
      const entry = entries[0];
      if (entry) {
        updateWidth(entry.contentRect.width);
      }
    });
  }, [containerElement]);

  const statusQuery = useEnvironmentQuery(
    readyEnvId !== null && readyCwd !== null && !isTurnRangeScope
      ? vcsEnvironment.status({
          environmentId: readyEnvId,
          input: { cwd: readyCwd },
        })
      : null,
    resolveMessages,
  );

  const isGitRepo = statusQuery.data?.isRepo ?? true;

  const reviewPreviewInput =
    readyCwd === null || !isGitRepo || isTurnRangeScope
      ? null
      : scope.kind === "working_tree"
        ? { cwd: readyCwd, sourceKind: "working-tree" as const }
        : scope.kind === "branch_range"
          ? {
              cwd: readyCwd,
              sourceKind: "branch-range" as const,
              ...(scope.baseRef ? { baseRef: scope.baseRef } : {}),
            }
          : { cwd: readyCwd, commitSha: scope.commitSha };

  const reviewDiffQuery = useEnvironmentQuery(
    readyEnvId !== null && reviewPreviewInput !== null
      ? reviewEnvironment.diffPreview({
          environmentId: readyEnvId,
          input: reviewPreviewInput,
        })
      : null,
    resolveMessages,
  );

  const turnThreadResolution =
    isTurnRangeScope && readyProject !== null
      ? resolveTurnRangeThreadId({
          domainState: domainProjection.state,
          conversationId: scope.conversationId,
          projectId: readyProject.id,
        })
      : null;

  const turnDiffQuery = useEnvironmentQuery(
    readyEnvId !== null &&
      isTurnRangeScope &&
      turnThreadResolution?.status === "ready" &&
      scope.kind === "turn_range"
      ? turnDiffQueryAtom({
          environmentId: readyEnvId,
          input: {
            threadId: turnThreadResolution.threadId,
            fromTurnCount: scope.fromTurnCount,
            toTurnCount: scope.toTurnCount,
          },
        })
      : null,
    resolveMessages,
  );

  const omittedPatchLabel = gt("Patch omitted for this file");

  let resolvedFiles: readonly DiffSurfaceFile[] = props.files ?? [];
  if (!hasExplicitFiles && isTurnRangeScope) {
    resolvedFiles = mapTurnDiffToDiffFiles(turnDiffQuery.data, readyProject?.title ?? "");
  } else if (!hasExplicitFiles && isGitRepo) {
    const targetKind =
      scope.kind === "working_tree"
        ? "working-tree"
        : scope.kind === "branch_range"
          ? "branch-range"
          : "commit";
    const matchedSource =
      reviewDiffQuery.data?.sources.find((source) => source.kind === targetKind) ??
      reviewDiffQuery.data?.sources[0] ??
      null;
    resolvedFiles = mapReviewSourceToDiffFiles(matchedSource, {
      omittedPatchLabel,
    });
  }

  const handleBringToConversation = (filePath: string) => {
    const reference = formatChatFileReference(filePath);
    if (!reference) return;
    appendReferenceToActiveTargetDraft(interactionStore, reference);
  };

  const handleOpenFile = (file: DiffSurfaceFile) => {
    if (props.onOpenFile) {
      props.onOpenFile(file.path);
      return;
    }
    spaceStore.openResourceInTemporaryLayer({
      kind: "file",
      projectId: props.resource.projectId,
      path: file.path,
    });
  };

  const handleRetry = () => {
    if (isTurnRangeScope) {
      turnDiffQuery.refresh();
      return;
    }
    statusQuery.refresh();
    reviewDiffQuery.refresh();
  };

  let loading = false;
  let error: string | null = null;
  let emptyTitle = scopeEmptyCopy(scope).title;
  let emptyDescription = scopeEmptyCopy(scope).description;

  if (!hasExplicitFiles) {
    if (projectScope.status === "loading") {
      loading = true;
    } else if (projectScope.status === "missing_project") {
      emptyTitle = <T>Project workspace unavailable</T>;
      emptyDescription = <T>Select an active project workspace to inspect file diffs.</T>;
    } else if (projectScope.status === "scratch_project") {
      emptyTitle = <T>Project repository required</T>;
      emptyDescription = (
        <T>Scratch sessions do not have a project workspace for diff inspection.</T>
      );
    } else if (!isTurnRangeScope && statusQuery.data?.isRepo === false) {
      emptyTitle = <T>Not a Git repository</T>;
      emptyDescription = <T>This project folder is not initialized as a Git repository yet.</T>;
    } else if (isTurnRangeScope) {
      if (domainProjection.status === "loading" && domainProjection.state === null) {
        loading = true;
      } else if (turnThreadResolution?.status === "unavailable") {
        emptyTitle = <T>Turn diff unavailable</T>;
        emptyDescription = (
          <T>Could not locate the conversation session associated with this turn range.</T>
        );
      } else if (turnDiffQuery.error !== null) {
        error = formatDiffErrorDetail(turnDiffQuery.error, gt("Unable to load turn diff."));
      } else if (turnDiffQuery.isPending && turnDiffQuery.data === null) {
        loading = true;
      }
    } else {
      if (statusQuery.error !== null) {
        error = formatDiffErrorDetail(statusQuery.error, gt("Unable to read Git status."));
      } else if (reviewDiffQuery.error !== null) {
        error = formatDiffErrorDetail(reviewDiffQuery.error, gt("Unable to load diff preview."));
      } else if (
        (statusQuery.isPending && statusQuery.data === null) ||
        (reviewDiffQuery.isPending && reviewDiffQuery.data === null)
      ) {
        loading = true;
      }
    }
  }

  const navigation: DiffSurfaceNavigation =
    props.navigation ?? (isNarrowWidth ? "headers" : "rail");

  return (
    <div
      ref={(node) => {
        attachTheme(node);
        setContainerElement(node);
      }}
      className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
    >
      <DiffSurface
        files={resolvedFiles}
        navigation={navigation}
        appearance={theme.appearance}
        defaultViewMode={props.defaultViewMode ?? "unified"}
        defaultWrapLines={props.defaultWrapLines}
        loading={loading}
        error={error}
        onRetry={handleRetry}
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
        onBringToConversation={handleBringToConversation}
        onCopyPath={(file) => copyPathToClipboard(file.path)}
        onOpenFile={handleOpenFile}
      />
    </div>
  );
}

/** Mounted resource view for `ResourceRef` kind `"diff"`. Default export only. */
export default function DiffResourceView(props: ViewProps<"diff">) {
  return <ConnectedDiffView {...props} />;
}
