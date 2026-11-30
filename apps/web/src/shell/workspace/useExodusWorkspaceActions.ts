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
import { msg, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStoreSnapshot } from "~/space/spaceStore";
import { describeResourceKind } from "~/space/viewRegistry";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { previewEnvironment } from "~/state/preview";
import { useKnownTerminalSessions } from "~/state/terminalSessions";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "~/ui/layout/toast";
import { buildWorkspaceViewPool } from "./workspaceViewPool";

const NO_PREVIEW_SESSIONS = Atom.make(AsyncResult.initial<never, never>(false));
const START_PREVIEW_COMMAND = "open-preview";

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
  space,
  onOpenResource,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly projectId: ProjectId | null;
  readonly space: SpaceStoreSnapshot;
  readonly onOpenResource: (resource: ResourceRef, persist: boolean) => void;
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
  const startPreview = useAtomCommand(previewEnvironment.open);
  const previewInFlight = useRef(false);
  const viewPool = buildWorkspaceViewPool(registry, space, projectId, translate, [
    { kind: "terminal", terminalId },
    ...previewResources,
  ]);
  const preview = registry.get("preview");
  const canStartPreview =
    preview &&
    environmentId !== null &&
    enabledPreviewThread !== null &&
    !viewPool.some(({ kind }) => kind === "preview");
  const previewLabel = translate(describeResourceKind("preview").label);
  const openPreview = (persist: boolean) => {
    if (environmentId === null || enabledPreviewThread === null || previewInFlight.current) return;
    const canFocus = captureWorkspaceFocus(environmentId);
    previewInFlight.current = true;
    void startPreview({
      environmentId,
      input: { threadId: enabledPreviewThread, reveal: false },
    })
      .then((result) => {
        if (result._tag === "Success" && canFocus() && registry.isEnabled("preview")) {
          onOpenResource({ kind: "preview", sessionId: result.value.tabId }, persist);
        }
      })
      .catch(() => {
        toastManager.add({ type: "error", title: translate(msg("Could not open preview.")) });
      })
      .finally(() => {
        previewInFlight.current = false;
      });
  };

  return {
    viewPool,
    addableViews: [
      ...viewPool.map(({ kind, resource, icon, title }) => ({
        id: kind,
        label: title,
        icon,
        onSelect: () => onOpenResource(resource, true),
      })),
      ...(canStartPreview
        ? [
            {
              id: START_PREVIEW_COMMAND,
              label: previewLabel,
              icon: preview.icon,
              onSelect: () => openPreview(true),
            },
          ]
        : []),
    ],
    optionalViews: viewPool.map((view) => ({ ...view, enabled: true })),
    extraCommands: canStartPreview
      ? [{ id: START_PREVIEW_COMMAND, title: previewLabel, iconKind: "preview" as const }]
      : undefined,
    onExecuteCustomCommand: (id: string) => {
      if (canStartPreview && id === START_PREVIEW_COMMAND) openPreview(false);
    },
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
