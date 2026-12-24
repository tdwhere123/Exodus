import { useAtomValue } from "@effect/atom-react";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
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
import { useEffect, useEffectEvent, useRef, type PointerEvent } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { DockDragController } from "~/space/dock/useDockDrag";
import { createViewRef, findViewLocation, type ViewRef } from "~/space/spaceLayout";
import { defaultSpaceStore, type SpaceStore, type SpaceStoreSnapshot } from "~/space/spaceStore";
import { readPrimaryEnvironmentId } from "~/environments/environments";
import { previewEnvironment } from "~/environments/workspace/collaboration";
import { primaryServerKeybindingsAtom } from "~/environments/server";
import {
  terminalEnvironment,
  useKnownTerminalSessions,
  USER_TERMINAL_THREAD_ID,
} from "~/environments/workspace/terminalSessions";
import { useAtomCommand } from "~/rpc/atomHooks";
import {
  buildWorkspaceAddableViews,
  buildWorkspaceDocking,
  buildWorkspaceViewPool,
  workspaceTerminalToggleTarget,
  type WorkspaceRegisteredProjectOption,
} from "./workspaceViewPool";
import { getPlatformBridge } from "~/platform/platformBridge";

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
  activeConversationId,
  domainState,
  environmentId,
  threadId,
  projectId,
  registeredProjects = [],
  space,
  onOpenResource,
  onRequireProject,
}: {
  readonly activeConversationId: ConversationId | null;
  readonly domainState: DomainProjectionState | null;
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly registeredProjects?: readonly WorkspaceRegisteredProjectOption[] | undefined;
  readonly space: SpaceStoreSnapshot;
  readonly onOpenResource: (resource: ResourceRef, persist: boolean) => void;
  readonly onRequireProject?: (() => void) | undefined;
}) {
  const translate = useMessages();
  const startDragRef = useRef<DockDragController["startTabDrag"]>(null);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const registry = defaultSpaceStore.registry;
  const docking = buildWorkspaceDocking(domainState, registry, translate);
  const enabledPreviewThread = registry.isEnabled("preview") ? threadId : null;
  const previewResources = useWorkspacePreviewResources(environmentId, enabledPreviewThread);
  const terminalSessions = useKnownTerminalSessions({
    environmentId: registry.isEnabled("terminal") ? environmentId : null,
    threadId: null,
  });
  const currentTerminals = terminalSessions?.filter(
    ({ target }) => target.threadId === (threadId ?? USER_TERMINAL_THREAD_ID),
  );
  const terminalDirectories = new Map<string, string>();
  for (const { target, state } of currentTerminals ?? []) {
    if (state.summary?.cwd) terminalDirectories.set(target.terminalId, state.summary.cwd);
  }
  const terminalId =
    currentTerminals?.[0]?.target.terminalId ??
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
  const closeTerminal = useAtomCommand(terminalEnvironment.close, "terminal close");
  const preferredTerminalThreadId = threadId ?? USER_TERMINAL_THREAD_ID;
  const resolveTerminalSession = (id: string) => {
    const matching = terminalSessions?.filter((session) => session.target.terminalId === id) ?? [];
    return (
      matching.find((session) => session.target.threadId === preferredTerminalThreadId) ??
      (matching.length === 1 ? matching[0] : undefined)
    );
  };
  const isTerminalActive = (id: string) => {
    if (environmentId === null) return false;
    if (terminalSessions === null) return true;
    const targetSession = resolveTerminalSession(id);
    if (!targetSession) return false;
    return targetSession.state.status === "running" || targetSession.state.status === "starting";
  };
  const closeClosedTerminalTabs = useEffectEvent((views: readonly ViewRef[]) => {
    if (environmentId === null) return;
    for (const view of views) {
      if (view.resource.kind !== "terminal") continue;
      const { terminalId } = view.resource;
      const targetSession = resolveTerminalSession(terminalId);
      const resolvedThreadId = targetSession?.target.threadId ?? preferredTerminalThreadId;
      void closeTerminal({
        environmentId,
        input: { threadId: resolvedThreadId, terminalId },
      });
    }
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- closes backing PTY sessions when terminal tabs are explicitly closed
  useEffect(() => defaultSpaceStore.onViewsClosed((views) => closeClosedTerminalTabs(views)), []);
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
    freeformDocking: {
      ...docking,
      terminalDirectories,
      isTerminalActive,
      startDragRef,
      projectTitles: new Map(registeredProjects.map(({ id, title }) => [id, title])),
    },
    onConversationPointerDown(id: ConversationId, event: PointerEvent<HTMLButtonElement>) {
      if (event.pointerType === "touch") return;
      const view = docking.views.find(
        ({ ref }) => ref.resource.kind === "conversation" && ref.resource.conversationId === id,
      );
      if (!view) return;
      const location = findViewLocation(space.effectiveLayout, view.ref.identityKey);
      if (location?.container === "navigation") return;
      startDragRef.current?.(
        {
          viewRef: view.ref,
          title: view.label,
          icon: view.icon,
          source:
            location ??
            (id === activeConversationId
              ? { container: "activity", anchor: true }
              : { container: "new" }),
        },
        event,
      );
    },
    optionalViews: viewPool.map((view) => ({ ...view, enabled: true })),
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

export function focusWorkspaceConversation(
  conversationId: ConversationId,
  store: SpaceStore = defaultSpaceStore,
) {
  defaultInteractionTargetStore.setExplicitTarget({ conversationId }, "user-select");
  revealWorkspaceConversation(conversationId, store);
}

/** Explicit navigation reveals a moved timeline in place, even in a collapsed pane. */
export function revealWorkspaceConversation(
  conversationId: ConversationId,
  store: SpaceStore = defaultSpaceStore,
) {
  while (store.getSnapshot().effectivePresentation === "focus") {
    if (!store.popTemporaryLayer()) break;
  }
  revealConversationView(store, timelineView(conversationId));
}

function timelineView(conversationId: ConversationId) {
  return createViewRef({ kind: "conversation", conversationId, presentation: "timeline" });
}

function revealConversationView(store: SpaceStore, view: ViewRef) {
  const location = findViewLocation(store.getSnapshot().effectiveLayout, view.identityKey);
  if (location?.container === "resources" || location?.container === "floating") {
    store.openViewInPane(view.resource, {
      container: "resources",
      alongsideIdentityKey: view.identityKey,
    });
  } else {
    store.activateView("activity", location?.container === "activity" ? view.identityKey : null);
  }
}

// Keep the anchor conversation selected: the temporary activity view owns both the
// visible timeline and its composer, while Back restores the previous layout.
export function openWorkspaceForkLayer(
  conversationId: ConversationId,
  store: SpaceStore = defaultSpaceStore,
): boolean {
  const top = store.getSnapshot().temporaryStack.at(-1);
  const view = timelineView(conversationId);
  if (top?.openedTimelineKey === view.identityKey) {
    revealConversationView(store, view);
    return true;
  }
  return store.openResourceInTemporaryLayer(view.resource, { container: "activity" });
}

export function popWorkspaceForkLayer(
  conversationId: ConversationId,
  store: SpaceStore = defaultSpaceStore,
): boolean {
  const top = store.getSnapshot().temporaryStack.at(-1);
  return (
    top?.openedTimelineKey === timelineView(conversationId).identityKey && store.popTemporaryLayer()
  );
}

export function openWorkspaceInboxTarget(
  resource: ResourceRef,
  store: SpaceStore = defaultSpaceStore,
): boolean {
  if (resource.kind === "conversation") {
    focusWorkspaceConversation(resource.conversationId, store);
    return true;
  }
  if (resource.kind === "activity-feed") return store.addViewToResources(resource);
  return store.openResourceInTemporaryLayer(resource);
}

export function useWorkspaceSettingsShortcut(onOpenSettings: () => void, enabled = true) {
  const openSettings = useEffectEvent(onOpenSettings);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- subscribes to global keyboard and native menu events while mounted
  useEffect(() => {
    if (!enabled) return;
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
    const unsubscribe = getPlatformBridge().onMenuAction((action) => {
      if (action === "open-settings") openSettings();
    });
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      unsubscribe?.();
    };
  }, [enabled]);
}
