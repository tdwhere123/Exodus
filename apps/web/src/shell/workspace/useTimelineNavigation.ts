import {
  findArtifactPreviewLocation,
  hasVerifiedExcerptNode,
} from "@exodus/client-runtime/content";
import {
  RichComponentId,
  RichViewId,
  type RichContentReplayRequest,
  type RichContentReplayResponse,
} from "@exodus/contracts/content";
import type { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import {
  DiffResourceRef,
  FileResourceRef,
  type ResourceRef,
} from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import type { RichContentHostProps } from "~/domains/conversation/rich-content/registry/RichContentHost";
import {
  enqueuePendingHistoryJump,
  type TimelineSlotProps,
} from "~/domains/conversation/timeline/ConversationTimelineView";
import { exodusStreams, readExodusDomainProjection } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { defaultSpaceStore } from "~/space/spaceStore";
import { toastManager } from "~/ui/layout/toast";
import { useOpenWorkspaceHistory } from "./historyWorkspaceNavigation";
import { captureWorkspaceFocus } from "./useExodusWorkspaceActions";

const isDiffResourceRef = Schema.is(DiffResourceRef);
const isFileResourceRef = Schema.is(FileResourceRef);

function openResource(resource: ResourceRef | null) {
  if (resource !== null) defaultSpaceStore.addViewToResources(resource);
}

const diffResourceForProject = (projectId: ProjectId | null): ResourceRef | null =>
  projectId === null ? null : { kind: "diff", projectId, scope: { kind: "working_tree" } };

function fileResourceForProject(projectId: ProjectId | null, path: string): ResourceRef | null {
  if (projectId === null) return null;
  const resource = { kind: "file" as const, projectId, path };
  return isFileResourceRef(resource) ? resource : null;
}

type TimelineNavigationCallbacks = {
  [K in "onOpenHistoryLink" | "onJumpToDiff" | "onOpenFile"]: NonNullable<TimelineSlotProps[K]>;
} & {
  [K in "onJumpToSource" | "onOpenArtifactPreview"]: NonNullable<RichContentHostProps[K]>;
};

export function useTimelineNavigation({
  conversationId,
  environmentId,
}: {
  readonly conversationId: ConversationId;
  readonly environmentId: EnvironmentId;
}): TimelineNavigationCallbacks {
  const gt = useGT();
  const openHistory = useOpenWorkspaceHistory();
  const replayView = useAtomCommand(exodusStreams.richContentReplay, { reportFailure: false });
  const onOpenHistoryLink: NonNullable<TimelineSlotProps["onOpenHistoryLink"]> = (
    target,
    openAnchor,
    origin,
  ) =>
    openHistory({
      target,
      intent: "source-link",
      returnTo: origin,
      domainState: readExodusDomainProjection(environmentId),
      environmentId,
      current: { conversationId, openAnchor },
    });

  // The displayed view can be stale. Only a fresh replay may navigate the initiating workspace.
  function openReplayedView(
    request: Omit<RichContentReplayRequest, "conversationId">,
    unavailableTitle: string,
    open: (replay: Extract<RichContentReplayResponse, { kind: "ready" }>) => boolean,
  ) {
    const canFocus = captureWorkspaceFocus(environmentId);
    const unavailable = () => {
      if (canFocus()) toastManager.add({ type: "error", title: unavailableTitle });
    };
    void replayView({ environmentId, input: { ...request, conversationId } })
      .then((result) => {
        if (!canFocus()) return;
        if (
          result._tag !== "Success" ||
          result.value.kind !== "ready" ||
          (result.value.view.conversationId !== conversationId && !result.value.view.reusable)
        ) {
          unavailable();
          return;
        }
        if (!open(result.value)) unavailable();
      })
      .catch(unavailable);
  }

  return {
    onJumpToDiff: ({ item: row, path }) => {
      const { item } = row;
      if (item.type !== "checkpoint" && item.type !== "file_change") {
        openResource(diffResourceForProject(row.projectId));
        return;
      }
      const resource = {
        kind: "diff",
        projectId: row.projectId,
        scope: {
          kind: "turn",
          environmentId,
          conversationId: row.conversationId,
          bindingId: row.bindingId,
          bindingGeneration: row.bindingGeneration,
          threadId: row.threadId,
          runId: row.runId,
          checkpoint:
            item.type === "checkpoint" ? { id: item.checkpointId, scopeId: item.scopeId } : null,
          ...(path === undefined ? {} : { path }),
        },
      };
      if (
        row.conversationId !== conversationId ||
        item.status !== "completed" ||
        item.threadId !== row.threadId ||
        item.runId !== row.runId ||
        !isDiffResourceRef(resource)
      ) {
        toastManager.add({ type: "error", title: gt("Turn diff unavailable") });
        return;
      }
      openResource(resource);
    },
    onOpenFile: (target) =>
      openResource(fileResourceForProject(target.item.projectId, target.path)),
    onOpenHistoryLink,
    onJumpToSource: ({ viewId, componentId, sourceRef }) =>
      openReplayedView(
        { viewId: RichViewId.make(viewId), excerptComponentId: RichComponentId.make(componentId) },
        gt("Unable to open referenced history."),
        ({ view, excerptTarget }) => {
          if (!excerptTarget || !hasVerifiedExcerptNode(view, componentId, sourceRef)) return false;
          onOpenHistoryLink(excerptTarget, (anchor) =>
            enqueuePendingHistoryJump({
              anchor,
              conversationId,
              environmentId,
              intent: "source-link",
            }),
          );
          return true;
        },
      ),
    onOpenArtifactPreview: (selection) =>
      openReplayedView({ viewId: selection.viewId }, gt("Preview unavailable"), ({ view }) => {
        const location = findArtifactPreviewLocation(selection, view);
        if (location === null) return false;
        const resource =
          location.previewMode === "diff"
            ? diffResourceForProject(location.projectId)
            : fileResourceForProject(location.projectId, location.relativePath);
        if (!resource) return false;
        openResource(resource);
        return true;
      }),
  };
}
