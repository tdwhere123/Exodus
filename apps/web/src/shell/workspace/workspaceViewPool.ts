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
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { resolveShortcutCommand, type ShortcutEventLike } from "~/shortcuts/keybindings";
import type { ConnectedAddableView } from "~/space/connected-panel/connectedTabGeometry";
import type { FreeformDocking } from "~/space/connected-panel/FreeformPaneActions";
import { createViewRef, resourcePanes } from "~/space/spaceLayout";
import type { SpaceStore, SpaceStoreSnapshot } from "~/space/spaceStore";
import {
  createDefaultResourceForKind,
  describeResourceKind,
  resolveViewMetadata,
  type ViewAddMenuCategory,
  type ViewRegistry,
} from "~/space/viewRegistry";
import { FolderSimple } from "~/ui/icons";

const ADD_MENU_CATEGORY_ORDER: readonly ViewAddMenuCategory[] = [
  "personal",
  "project",
  "run",
  "follow-up",
];

function categoryGroupLabel(
  category: ViewAddMenuCategory,
  translate: MessageResolver,
  soleProjectTitle?: string,
): string {
  switch (category) {
    case "personal":
      return translate(msg("Personal"));
    case "project": {
      const projectLabel = translate(msg("Project"));
      return soleProjectTitle === undefined
        ? projectLabel
        : `${projectLabel} · ${soleProjectTitle}`;
    }
    case "run":
      return translate(msg("Run and view"));
    case "follow-up":
      return translate(msg("Follow-up work"));
  }
}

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
    const resource = createDefaultResourceForKind(
      kind,
      { projectId, recent, live: liveResources },
      registry,
    );
    return resource
      ? [
          {
            kind,
            resource,
            icon: manifest.icon,
            title: translate(describeResourceKind(kind, registry).label),
          },
        ]
      : [];
  });
}

/** Add menu only: keep existing view choices and group them declaratively from ViewManifest metadata. */
function groupWorkspaceAddableViews(
  views: readonly ConnectedAddableView[],
  registry: ViewRegistry,
  translate: MessageResolver,
  soleProjectTitle?: string,
): ConnectedAddableView[] {
  const buckets = new Map<
    ViewAddMenuCategory,
    Array<{ view: ConnectedAddableView; order: number }>
  >(ADD_MENU_CATEGORY_ORDER.map((category) => [category, []]));
  const uncategorized: ConnectedAddableView[] = [];

  for (const view of views) {
    const kind = (view.resource?.kind ?? view.setupKind ?? view.id) as ResourceRefKind;
    const metadata = registry.get(kind) ? resolveViewMetadata(kind, registry) : undefined;
    const category = metadata?.category;
    const bucket = category ? buckets.get(category) : undefined;
    if (bucket) {
      bucket.push({
        view,
        order: metadata?.categoryOrder ?? Number.MAX_SAFE_INTEGER,
      });
    } else {
      uncategorized.push(view);
    }
  }

  const grouped: ConnectedAddableView[] = [];
  for (const category of ADD_MENU_CATEGORY_ORDER) {
    const entries = buckets.get(category) ?? [];
    entries.sort((left, right) => left.order - right.order);
    const groupLabel = categoryGroupLabel(category, translate, soleProjectTitle);
    for (const entry of entries) {
      grouped.push({ ...entry.view, groupLabel });
    }
  }
  return [...grouped, ...uncategorized];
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
  // Registered folders are browse destinations, never an implicit project binding.
  const baseViews: ConnectedAddableView[] = viewPool
    .filter(
      ({ kind }) => projectId !== null || !resolveViewMetadata(kind, registry).requiresProject,
    )
    .map(({ kind, resource, icon, title }) => ({
      id: kind,
      resource,
      label: title,
      icon,
      onSelect: () => onOpenResource(resource, true),
    }));
  if (projectId !== null) return groupWorkspaceAddableViews(baseViews, registry, translate);

  const recent = collectRecentResources(snapshot, liveResources);
  const presentKinds = new Set(viewPool.map(({ kind }) => kind));
  const unboundManifests = registry
    .list()
    .filter(
      (manifest) =>
        manifest.domain === "files" &&
        resolveViewMetadata(manifest.kind, registry).requiresProject === true &&
        manifest.containers.includes("resources") &&
        registry.isEnabled(manifest.kind) &&
        !presentKinds.has(manifest.kind),
    );
  const soleProject = registeredProjects.length === 1 ? registeredProjects[0] : undefined;
  const bindDetail = translate(
    registeredProjects.length > 0 ? msg("Bind project") : msg("Add project folder"),
  );

  const projectViews: ConnectedAddableView[] = unboundManifests.map((manifest) => {
    const label = translate(describeResourceKind(manifest.kind, registry).label);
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
      const resource = createDefaultResourceForKind(
        manifest.kind,
        { projectId: soleProject.id, recent, live: liveResources },
        registry,
      );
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
        const resource = createDefaultResourceForKind(
          manifest.kind,
          { projectId: project.id, recent, live: liveResources },
          registry,
        );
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

  return groupWorkspaceAddableViews(
    [...baseViews, ...projectViews],
    registry,
    translate,
    soleProject?.title,
  );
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
  const prioritized = views
    .map((view) => ({
      view,
      order: resolveViewMetadata(view.resource.kind, store.registry).workbenchToggleOrder,
    }))
    .filter(
      (entry): entry is { readonly view: { resource: ResourceRef }; readonly order: number } =>
        entry.order !== undefined,
    )
    .sort((left, right) => left.order - right.order);
  for (const { view } of prioritized) {
    if (openWorkspaceResource(store, view.resource, true)) return;
  }
  store.setResourcesCollapsed(false);
}
