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
import { defaultSpaceStore, type SpaceStore, type SpaceStoreSnapshot } from "~/space/spaceStore";
import { readPrimaryEnvironmentId } from "~/environments/environments";
import { previewEnvironment } from "~/environments/workspace/collaboration";
import { primaryServerKeybindingsAtom } from "~/environments/server";
import { useKnownTerminalSessions } from "~/environments/workspace/terminalSessions";
import {
  buildWorkspaceAddableViews,
  buildWorkspaceViewPool,
  workspaceTerminalToggleTarget,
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
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const registry = defaultSpaceStore.registry;
  const enabledPreviewThread = registry.isEnabled("preview") ? threadId : null;
  const previewResources = useWorkspacePreviewResources(environmentId, enabledPreviewThread);
  const terminalSessions = useKnownTerminalSessions({
    environmentId: registry.isEnabled("terminal") ? environmentId : null,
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
  const terminalResource = viewPool.find((view) => view.kind === "terminal")?.resource ?? null;
  const toggleTerminal = useEffectEvent((event: KeyboardEvent) => {
    if (!workspaceTerminalToggleTarget(event, keybindings, terminalResource)) return;
    event.preventDefault();
    if (terminalResource) onOpenResource(terminalResource, true);
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to terminal.toggle while the workspace is mounted
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => toggleTerminal(event);
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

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

// Keep the anchor conversation selected: the temporary activity view owns both the
// visible timeline and its composer, while Back restores the previous layout.
export function openWorkspaceForkLayer(
  conversationId: ConversationId,
  label: string,
  store: SpaceStore = defaultSpaceStore,
): boolean {
  if (
    activeExtraConversationId(store.getSnapshot().temporaryStack.at(-1)?.layout) === conversationId
  ) {
    return true;
  }
  return store.openResourceInTemporaryLayer(
    { kind: "conversation", conversationId, presentation: "timeline" },
    { container: "activity", label },
  );
}

function activeExtraConversationId(layout: SpaceStoreSnapshot["effectiveLayout"] | undefined) {
  const extras = layout?.activity.extras;
  const resource = extras?.views.find(
    ({ identityKey }) => identityKey === extras.activeKey,
  )?.resource;
  return resource?.kind === "conversation" ? resource.conversationId : null;
}

export function popWorkspaceForkLayer(
  conversationId: ConversationId,
  store: SpaceStore = defaultSpaceStore,
): boolean {
  const top = store.getSnapshot().temporaryStack.at(-1);
  return activeExtraConversationId(top?.layout) === conversationId && store.popTemporaryLayer();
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
