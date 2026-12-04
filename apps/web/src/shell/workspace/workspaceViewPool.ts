import {
  selectForkById,
  selectMainBindingForBot,
  selectRoomById,
  selectRoomCoordinator,
} from "@exodus/client-runtime/conversation";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { DEFAULT_TERMINAL_ID } from "@exodus/contracts/workspace";

import type { MessageResolver } from "~/i18n/messages";
import type { SpaceStore, SpaceStoreSnapshot } from "~/space/spaceStore";
import {
  describeResourceKind,
  makeIssueBrowserResource,
  makePullRequestBrowserResource,
  PROJECT_FILES_ROOT_PATH,
  type ViewRegistry,
} from "~/space/viewRegistry";

export function resolveWorkspaceProjectId(
  state: DomainProjectionState,
  conversation: DomainProjectionState["conversations"][string] | null | undefined,
): ProjectId | null {
  switch (conversation?.kind) {
    case "room":
      return selectRoomById(state, conversation.roomId)?.projectId ?? null;
    case "main": {
      const binding = selectMainBindingForBot(state, conversation.botId);
      return binding?.status === "valid" ? binding.projectId : null;
    }
    case "fork": {
      const fork = selectForkById(state, conversation.conversationId);
      return fork?.status === "active" ? fork.projectId : null;
    }
    default:
      return null;
  }
}

export function resolveRoomPreviewThread(state: DomainProjectionState, roomId: RoomId) {
  const coordinator = selectRoomCoordinator(state, roomId);
  if (!coordinator?.isValid) return null;
  const key = currentBindingKey({
    kind: "room_member",
    roomId,
    botId: coordinator.botId,
    scopeProjectId: selectRoomById(state, roomId)?.projectId ?? null,
  });
  const current = state.currentBindings[key];
  const binding = current ? state.bindings[current.bindingId] : undefined;
  return binding?.status === "valid" ? binding.threadId : null;
}

function defaultResourceForKind(
  kind: ResourceRefKind,
  projectId: ProjectId | null,
  recent: readonly ResourceRef[],
): ResourceRef | undefined {
  switch (kind) {
    case "file":
      return projectId
        ? (recent.find((ref) => ref.kind === "file" && ref.projectId === projectId) ?? {
            kind,
            projectId,
            path: PROJECT_FILES_ROOT_PATH,
          })
        : undefined;
    case "git":
      return projectId ? { kind, projectId } : undefined;
    case "diff":
      return projectId ? { kind, projectId, scope: { kind: "working_tree" } } : undefined;
    case "terminal":
      return projectId
        ? (recent.find((ref) => ref.kind === "terminal") ?? {
            kind,
            terminalId: DEFAULT_TERMINAL_ID,
          })
        : undefined;
    case "preview":
      return (
        recent.find((ref) => ref.kind === "preview") ?? {
          kind: "preview",
          sessionId: "new",
        }
      );
    case "workflow":
    case "device":
      return recent.find((ref) => ref.kind === kind);
    case "pr":
      return projectId
        ? (recent.find((ref) => ref.kind === "pr" && ref.projectId === projectId) ??
            makePullRequestBrowserResource(projectId))
        : undefined;
    case "issue":
      return projectId
        ? (recent.find((ref) => ref.kind === "issue" && ref.projectId === projectId) ??
            makeIssueBrowserResource(projectId))
        : undefined;
    case "attention":
    case "automation":
      return { kind };
    case "activity-feed":
    case "background-work":
      return { kind, filter: {} };
    default:
      return undefined;
  }
}

export function buildWorkspaceViewPool(
  registry: ViewRegistry,
  snapshot: SpaceStoreSnapshot,
  projectId: ProjectId | null,
  translate: MessageResolver,
  liveResources: readonly ResourceRef[] = [],
) {
  const layouts = [snapshot.effectiveLayout, ...snapshot.spaces.map((space) => space.saved)];
  const recent = [
    ...liveResources,
    ...layouts.flatMap((layout) => [
      ...layout.resources.panes.flatMap((pane) => pane.views.map((view) => view.resource)),
      ...layout.activity.extras.views.map((view) => view.resource),
    ]),
  ];
  return registry.list().flatMap((manifest) => {
    const { kind } = manifest;
    if (!manifest.containers.includes("resources") || !registry.isEnabled(kind)) return [];
    const resource = defaultResourceForKind(kind, projectId, recent);
    return resource
      ? [
          {
            kind,
            resource,
            icon: manifest.icon,
            title: translate(describeResourceKind(kind).label),
          },
        ]
      : [];
  });
}

export function openWorkspaceResource(store: SpaceStore, resource: ResourceRef, persist = false) {
  const snapshot = store.getSnapshot();
  const key = store.registry.get(resource.kind)?.identityKey(resource);
  const index = snapshot.effectiveLayout.resources.panes.findIndex((pane) =>
    pane.views.some((view) => view.identityKey === key),
  );
  if (key !== undefined && index >= 0) {
    store.activateView("resources", key, index === 1 ? 1 : 0);
    store.setResourcesCollapsed(false);
    return true;
  }
  return persist && snapshot.temporaryStack.length === 0
    ? store.addViewToResources(resource)
    : store.openResourceInTemporaryLayer(resource);
}

export function toggleWorkspaceResources(
  store: SpaceStore,
  views: readonly { resource: ResourceRef }[],
) {
  const { resources } = store.getSnapshot().effectiveLayout;
  if (!resources.collapsed || resources.panes.some((pane) => pane.views.length > 0)) {
    store.setResourcesCollapsed(!resources.collapsed);
    return;
  }
  for (const kind of ["file", "git", "diff", "activity-feed", "background-work"] as const) {
    const view = views.find(({ resource }) => resource.kind === kind);
    if (view && openWorkspaceResource(store, view.resource, true)) return;
  }
}
