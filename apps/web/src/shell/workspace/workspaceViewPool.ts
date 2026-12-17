import { selectActiveBots, selectAllBots, selectMainBot } from "@exodus/client-runtime/bot";
import {
  selectForkById,
  selectMainBindingForBot,
  selectMainConversationForBot,
  selectRoomById,
  selectRoomCoordinator,
  selectRooms,
} from "@exodus/client-runtime/conversation";
import {
  currentBindingKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { ResolvedKeybindingsConfig } from "@exodus/contracts/content";
import type { ConversationId, ProjectId, RoomId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { DEFAULT_TERMINAL_ID } from "@exodus/contracts/workspace";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { resolveShortcutCommand, type ShortcutEventLike } from "~/shortcuts/keybindings";
import type { ConnectedAddableView } from "~/space/connected-panel/connectedTabGeometry";
import type { FreeformDocking } from "~/space/connected-panel/FreeformPaneActions";
import { createViewRef, resourcePanes } from "~/space/spaceLayout";
import type { SpaceStore, SpaceStoreSnapshot } from "~/space/spaceStore";
import {
  describeResourceKind,
  makeIssueBrowserResource,
  makePullRequestBrowserResource,
  PROJECT_FILES_ROOT_PATH,
  type ViewRegistry,
} from "~/space/viewRegistry";
import { FolderSimple } from "~/ui/icons";

const PROJECT_VIEW_KINDS = ["file", "diff", "git", "pr", "issue"] as const;
const PROJECT_SCOPED_VIEW_KINDS: ReadonlySet<ResourceRefKind> = new Set(PROJECT_VIEW_KINDS);
const RUN_VIEW_KINDS = ["terminal", "preview", "device"] as const;
const FOLLOW_UP_VIEW_KINDS = [
  "attention",
  "activity-feed",
  "background-work",
  "automation",
] as const;

export interface WorkspaceRegisteredProjectOption {
  readonly id: ProjectId;
  readonly title: string;
}

export function buildWorkspaceDocking(
  state: DomainProjectionState | null,
  registry: ViewRegistry,
  translate: MessageResolver,
): FreeformDocking {
  const views: FreeformDocking["views"][number][] = [];
  const manifest = registry.get("conversation");
  if (state && manifest && registry.isEnabled("conversation")) {
    const add = (conversationId: ConversationId, label: string) => {
      const ref = createViewRef({ kind: "conversation", conversationId, presentation: "timeline" });
      views.push({ ref, label, icon: manifest.icon });
    };
    for (const bot of selectActiveBots(state)) {
      if (bot.deletionBarrierAt !== null) continue;
      const main = selectMainConversationForBot(state, bot.botId);
      if (main) add(main.conversationId, bot.name);
    }
    for (const room of selectRooms(state)) {
      const conversation = state.conversations[room.conversationId];
      if (conversation?.kind === "room" && conversation.roomId === room.roomId) {
        add(room.conversationId, room.name);
      }
    }
  }
  return {
    textOnly: true,
    views,
    groupLabel: translate(msg("Conversations")),
    moreViewsLabel: translate(msg("More views")),
    moveLabel: translate(msg("Move here")),
    mergeLabel: translate(msg("Merge into")),
    focusLabel: translate(msg("Focus mode")),
    exitFocusLabel: translate(msg("Exit focus mode")),
    closeLabel: translate(msg("Close pane")),
    emptyHint: translate(msg("Use + to add a view.")),
  };
}

export function resolveDefaultBotConversationId(domainState: DomainProjectionState) {
  const mainBot = selectMainBot(domainState);
  const candidates = [
    ...(mainBot ? [mainBot] : []),
    ...selectActiveBots(domainState).filter((bot) => bot.botId !== mainBot?.botId),
    ...selectAllBots(domainState).filter(
      (bot) => bot.lifecycle !== "deleted" && bot.lifecycle !== "active",
    ),
  ];
  for (const bot of candidates) {
    const mainConversation = selectMainConversationForBot(domainState, bot.botId);
    if (mainConversation !== null) return mainConversation.conversationId;
  }
  return null;
}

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
  live: readonly ResourceRef[],
): ResourceRef | undefined {
  switch (kind) {
    case "matter":
    case "daily-files":
      return { kind };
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
      return (
        live.find((ref) => ref.kind === "terminal") ?? {
          kind,
          terminalId: DEFAULT_TERMINAL_ID,
        }
      );
    case "preview":
      return (
        live.find((ref) => ref.kind === "preview") ?? {
          kind: "preview",
          sessionId: "new",
        }
      );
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

function collectRecentResources(
  snapshot: SpaceStoreSnapshot,
  liveResources: readonly ResourceRef[],
): ResourceRef[] {
  const layouts = [snapshot.effectiveLayout, ...snapshot.spaces.map((space) => space.saved)];
  return [
    ...liveResources,
    ...layouts.flatMap((layout) => [
      ...resourcePanes(layout.resources).flatMap((pane) => pane.views.map((view) => view.resource)),
      ...layout.activity.extras.views.map((view) => view.resource),
    ]),
  ];
}

export function buildWorkspaceViewPool(
  registry: ViewRegistry,
  snapshot: SpaceStoreSnapshot,
  projectId: ProjectId | null,
  translate: MessageResolver,
  liveResources: readonly ResourceRef[] = [],
) {
  const recent = collectRecentResources(snapshot, liveResources);
  return registry.list().flatMap((manifest) => {
    const { kind } = manifest;
    if (!manifest.containers.includes("resources") || !registry.isEnabled(kind)) return [];
    const resource = defaultResourceForKind(kind, projectId, recent, liveResources);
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

/** Add menu only: keep existing view choices and group them by what the user wants to do. */
function groupWorkspaceAddableViews(
  views: readonly ConnectedAddableView[],
  translate: MessageResolver,
  soleProjectTitle?: string,
): ConnectedAddableView[] {
  const projectLabel = translate(msg("Project"));
  const sections = [
    [translate(msg("Personal")), ["daily-files", "matter"]],
    [
      soleProjectTitle === undefined ? projectLabel : `${projectLabel} · ${soleProjectTitle}`,
      PROJECT_VIEW_KINDS,
    ],
    [translate(msg("Run and view")), RUN_VIEW_KINDS],
    [translate(msg("Follow-up work")), FOLLOW_UP_VIEW_KINDS],
  ] as const;
  const remaining = new Map(views.map((view) => [view.id, view]));
  const grouped: ConnectedAddableView[] = [];
  for (const [groupLabel, kinds] of sections) {
    for (const kind of kinds) {
      const view = remaining.get(kind);
      if (view) {
        grouped.push({ ...view, groupLabel });
        remaining.delete(kind);
      }
    }
  }
  return [...grouped, ...remaining.values()];
}

export function buildWorkspaceAddableViews({
  registry,
  snapshot,
  viewPool,
  projectId,
  registeredProjects,
  translate,
  liveResources = [],
  onOpenResource,
  onRequireProject,
}: {
  readonly registry: ViewRegistry;
  readonly snapshot: SpaceStoreSnapshot;
  readonly viewPool: ReturnType<typeof buildWorkspaceViewPool>;
  readonly projectId: ProjectId | null;
  readonly registeredProjects: readonly WorkspaceRegisteredProjectOption[];
  readonly translate: MessageResolver;
  readonly liveResources?: readonly ResourceRef[] | undefined;
  readonly onOpenResource: (resource: ResourceRef, persist: boolean) => void;
  readonly onRequireProject?: (() => void) | undefined;
}): ConnectedAddableView[] {
  const baseViews: ConnectedAddableView[] = viewPool.map(({ kind, resource, icon, title }) => ({
    id: kind,
    resource,
    label: title,
    icon,
    onSelect: () => onOpenResource(resource, true),
  }));
  if (projectId !== null) return groupWorkspaceAddableViews(baseViews, translate);

  const recent = collectRecentResources(snapshot, liveResources);
  const presentKinds = new Set(viewPool.map(({ kind }) => kind));
  const unboundManifests = registry
    .list()
    .filter(
      (manifest) =>
        PROJECT_SCOPED_VIEW_KINDS.has(manifest.kind) &&
        manifest.containers.includes("resources") &&
        registry.isEnabled(manifest.kind) &&
        !presentKinds.has(manifest.kind),
    );
  const soleProject = registeredProjects.length === 1 ? registeredProjects[0] : undefined;
  const bindDetail = translate(
    registeredProjects.length > 0 ? msg("Bind project") : msg("Add project folder"),
  );

  const projectViews: ConnectedAddableView[] = unboundManifests.map((manifest) => {
    const label = translate(describeResourceKind(manifest.kind).label);
    if (registeredProjects.length === 0) {
      return {
        id: manifest.kind,
        setupKind: manifest.kind,
        label,
        icon: manifest.icon,
        detail: bindDetail,
        onSelect: () => onRequireProject?.(),
      };
    }
    if (soleProject) {
      const resource = defaultResourceForKind(manifest.kind, soleProject.id, recent, liveResources);
      return {
        id: manifest.kind,
        resource,
        label,
        icon: manifest.icon,
        onSelect: () => {
          if (resource) onOpenResource(resource, true);
          else onRequireProject?.();
        },
      };
    }
    return {
      id: manifest.kind,
      label,
      icon: manifest.icon,
      children: registeredProjects.flatMap((project) => {
        const resource = defaultResourceForKind(manifest.kind, project.id, recent, liveResources);
        if (!resource) return [];
        return [
          {
            id: `${manifest.kind}:${project.id}`,
            resource,
            label: project.title,
            icon: FolderSimple,
            onSelect: () => onOpenResource(resource, true),
          },
        ];
      }),
      onSelect: () => onRequireProject?.(),
    };
  });

  return groupWorkspaceAddableViews([...baseViews, ...projectViews], translate, soleProject?.title);
}

type TerminalToggleEvent = ShortcutEventLike & {
  readonly defaultPrevented?: boolean;
  readonly isComposing?: boolean;
  readonly repeat?: boolean;
};

/** `terminal.toggle` opens the user terminal. It never asks for a project. */
export function workspaceTerminalToggleTarget(
  event: TerminalToggleEvent,
  keybindings: ResolvedKeybindingsConfig,
  resource: ResourceRef | null,
  options?: { readonly platform?: string },
): ResourceRef | null {
  if (resource?.kind !== "terminal") return null;
  if (event.defaultPrevented || event.isComposing || event.repeat) return null;
  if (resolveShortcutCommand(event, keybindings, options) !== "terminal.toggle") return null;
  return resource;
}

export function openWorkspaceResource(store: SpaceStore, resource: ResourceRef, persist = false) {
  const snapshot = store.getSnapshot();
  const key = store.registry.get(resource.kind)?.identityKey(resource);
  const index = resourcePanes(snapshot.effectiveLayout.resources).findIndex((pane) =>
    pane.views.some((view) => view.identityKey === key),
  );
  if (key !== undefined && index >= 0) {
    store.activateView("resources", key, index);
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
  if (!resources.collapsed || resourcePanes(resources).some((pane) => pane.views.length > 0)) {
    store.setResourcesCollapsed(!resources.collapsed);
    return;
  }
  // Projectless conversations can open the Workbench without starting a resource.
  for (const kind of ["file", "git", "diff"] as const) {
    const view = views.find(({ resource }) => resource.kind === kind);
    if (view && openWorkspaceResource(store, view.resource, true)) return;
  }
  store.setResourcesCollapsed(false);
}
