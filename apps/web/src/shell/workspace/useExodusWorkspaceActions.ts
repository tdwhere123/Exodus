import { useAtomValue } from "@effect/atom-react";
import type {
  ConversationId,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { nextTerminalId } from "@exodus/shared/terminalLabels";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStoreSnapshot } from "~/space/spaceStore";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import {
  buildWorkspaceAddableViews,
  buildWorkspaceViewPool,
  type WorkspaceRegisteredProjectOption,
} from "./workspaceViewPool";

const NO_PREVIEW_SESSIONS = Atom.make(AsyncResult.initial<never, never>(false));

function useWorkspacePreviewResources(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
): readonly ResourceRef[] {
  const result = useAtomValue(
    environmentId !== null && threadId !== null
      ? previewEnvironment.list({ environmentId, input: { threadId } })
      : NO_PREVIEW_SESSIONS,
  );
  return result._tag === "Success"
    ? result.value.sessions.map((session) => ({ kind: "preview", sessionId: session.tabId }))
    : [];
}

export function useWorkspaceViewOptions({
  environmentId,
  threadId,
  projectId,
  registeredProjects = [],
  space,
  onOpenResource,
  onRequireProject,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly registeredProjects?: readonly WorkspaceRegisteredProjectOption[] | undefined;
  readonly space: SpaceStoreSnapshot;
  readonly onOpenResource: (resource: ResourceRef, persist: boolean) => void;
  readonly onRequireProject?: (() => void) | undefined;
}) {
  const translate = useMessages();
  const registry = defaultSpaceStore.registry;
  const enabledPreviewThread = registry.isEnabled("preview") ? threadId : null;
  const previewResources = useWorkspacePreviewResources(environmentId, enabledPreviewThread);
  const terminalSessions = useKnownTerminalSessions({
    environmentId: projectId && registry.isEnabled("terminal") ? environmentId : null,
    threadId: null,
  });
  const terminalId =
    terminalSessions?.find(({ target }) => target.threadId === threadId)?.target.terminalId ??
    nextTerminalId(terminalSessions?.map(({ target }) => target.terminalId) ?? []);
  const liveResources: readonly ResourceRef[] = [
    { kind: "terminal", terminalId },
    ...previewResources,
  ];
  const viewPool = buildWorkspaceViewPool(registry, space, projectId, translate, liveResources);
  const addableViews = buildWorkspaceAddableViews({
    registry,
    snapshot: space,
    viewPool,
    projectId,
    registeredProjects,
    translate,
    liveResources,
    onOpenResource,
    onRequireProject,
  });

  return {
    viewPool,
    addableViews,
    optionalViews: viewPool.map((view) => ({ ...view, enabled: true })),
    extraCommands: undefined,
    onExecuteCustomCommand: () => {},
  };
}

export function captureWorkspaceFocus(environmentId: EnvironmentId | null) {
  const target = defaultInteractionTargetStore.getActiveTarget();
  const revision = defaultSpaceStore.getSnapshot().revision;
  return () =>
    environmentId === readPrimaryEnvironmentId() &&
    target === defaultInteractionTargetStore.getActiveTarget() &&
    revision === defaultSpaceStore.getSnapshot().revision;
}

export function focusWorkspaceConversation(conversationId: ConversationId) {
  defaultInteractionTargetStore.setExplicitTarget({ conversationId }, "user-select");
  defaultSpaceStore.activateView("activity", null);
}

export function openWorkspaceInboxTarget(resource: ResourceRef): boolean {
  if (resource.kind === "conversation") {
    focusWorkspaceConversation(resource.conversationId);
    return true;
  }
  if (resource.kind === "activity-feed") return defaultSpaceStore.addViewToResources(resource);
  return defaultSpaceStore.openResourceInTemporaryLayer(resource);
}

export function useWorkspaceSettingsShortcut(onOpenSettings: () => void) {
  const openSettings = useEffectEvent(onOpenSettings);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to global keyboard and native menu events while mounted
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.key !== "," ||
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      event.preventDefault();
      openSettings();
    };

    window.addEventListener("keydown", handleKeyDown);
    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "open-settings") openSettings();
    });
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      unsubscribe?.();
    };
  }, []);
}
