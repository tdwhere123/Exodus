import { selectActiveBots } from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectMainConversationForBot,
  selectRooms,
} from "@exodus/client-runtime/conversation";
import {
  selectObservationRules,
  selectObservationSubscriptions,
} from "@exodus/client-runtime/observation";
import type { ConversationId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef, ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { msg, useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import type { MessageResolver } from "~/i18n/messages";
import type { SpaceLayout } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import {
  describeResourceKind,
  describeResourceSummary,
  describeResourceTitle,
  type ViewRegistry,
} from "~/space/viewRegistry";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusDomainProjection, useExodusObservationProjection } from "~/state/exodus";
import type {
  CommandPaletteAutomationInput,
  CommandPaletteBotInput,
  CommandPaletteOpenResourceInput,
  CommandPaletteOptionalViewInput,
  CommandPaletteRoomInput,
  CommandPaletteSpaceInput,
  ConnectedExodusCommandPaletteProps,
} from "./commandPaletteTypes";
import { ExodusCommandPalette } from "./ExodusCommandPalette";

function countLayoutViews(layout: SpaceLayout): number {
  let count = layout.activity.extras.views.length;
  for (const pane of layout.resources.panes) {
    count += pane.views.length;
  }
  return count;
}

function collectOpenResourcesFromLayout(
  layout: SpaceLayout,
  registry: ViewRegistry,
  translate: MessageResolver,
): readonly CommandPaletteOpenResourceInput[] {
  const openResources: CommandPaletteOpenResourceInput[] = [];

  for (const view of layout.activity.extras.views) {
    const manifest = registry.get(view.resource.kind);
    openResources.push({
      identityKey: view.identityKey,
      resource: view.resource,
      title: manifest
        ? manifest.title(view.resource, translate)
        : describeResourceTitle(view.resource, translate),
      subtitle: describeResourceSummary(view.resource),
      container: "activity",
      isActive: layout.activity.extras.activeKey === view.identityKey,
    });
  }

  layout.resources.panes.forEach((pane, index) => {
    const paneIndex = index === 1 ? 1 : 0;
    for (const view of pane.views) {
      const manifest = registry.get(view.resource.kind);
      openResources.push({
        identityKey: view.identityKey,
        resource: view.resource,
        title: manifest
          ? manifest.title(view.resource, translate)
          : describeResourceTitle(view.resource, translate),
        subtitle: describeResourceSummary(view.resource),
        container: "resources",
        paneIndex,
        isActive: pane.activeKey === view.identityKey,
      });
    }
  });

  return openResources;
}

function defaultResourceForOptionalKind(
  kind: ResourceRefKind,
  primaryProjectId: ProjectId | null,
): ResourceRef | null {
  switch (kind) {
    case "attention":
      return { kind: "attention" };
    case "activity-feed":
      return { kind: "activity-feed", filter: {} };
    case "background-work":
      return { kind: "background-work", filter: {} };
    case "automation":
      return { kind: "automation" };
    case "git":
      return primaryProjectId ? { kind: "git", projectId: primaryProjectId } : null;
    default:
      return null;
  }
}

function buildConnectedOptionalViews(
  registry: ViewRegistry,
  provided: readonly CommandPaletteOptionalViewInput[] | undefined,
  primaryProjectId: ProjectId | null,
  translate: MessageResolver,
): readonly CommandPaletteOptionalViewInput[] {
  if (provided !== undefined) {
    return provided.filter((view) => {
      if (!view.enabled) return false;
      return registry.get(view.kind) ? registry.isEnabled(view.kind) : true;
    });
  }

  const views: CommandPaletteOptionalViewInput[] = [];
  for (const manifest of registry.list()) {
    if (!manifest.disableable) continue;
    if (!registry.isEnabled(manifest.kind)) continue;
    const resource = defaultResourceForOptionalKind(manifest.kind, primaryProjectId);
    if (!resource) continue;
    const descriptor = describeResourceKind(manifest.kind);
    views.push({
      kind: manifest.kind,
      title: translate(descriptor.label),
      subtitle: translate(msg("Open {name} view", { name: translate(descriptor.label) })),
      enabled: true,
      resource,
    });
  }
  return views;
}

export function ConnectedExodusCommandPalette({
  open,
  onOpenChange,
  environmentId: environmentIdProp,
  spaceStore = defaultSpaceStore,
  interactionStore = defaultInteractionTargetStore,
  currentTheme,
  optionalViews: optionalViewsProp,
  extraCommands,
  shortcutEnabled = true,
  className,
  ...handlers
}: ConnectedExodusCommandPaletteProps) {
  const gt = useGT();
  const translate = useMessages();
  const snapshot = useSyncExternalStore(
    spaceStore.subscribe,
    spaceStore.getSnapshot,
    spaceStore.getSnapshot,
  );
  const activeTarget = useActiveInteractionTarget(interactionStore);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const domain = useExodusDomainProjection(resolvedEnvironmentId);
  const observation = useExodusObservationProjection(resolvedEnvironmentId);
  const allProjects = useProjects();
  const envProjects =
    resolvedEnvironmentId === null
      ? []
      : allProjects.filter((project) => project.environmentId === resolvedEnvironmentId);
  const projectTitles = new Map(envProjects.map((project) => [project.id, project.title]));
  const activeConversationId: ConversationId | null = activeTarget?.conversationId ?? null;

  const bots: CommandPaletteBotInput[] = selectActiveBots(domain.state).map((bot) => {
    const mainConv = selectMainConversationForBot(domain.state, bot.botId);
    const conversationId = mainConv?.conversationId ?? null;
    const unread =
      conversationId !== null
        ? domain.state.conversationReadStates[conversationId]?.unreadCount
        : null;
    return {
      botId: bot.botId,
      name: bot.name,
      conversationId,
      isMain: bot.isMain,
      lifecycle: bot.lifecycle,
      modelLabel: bot.defaultModel?.model,
      unreadCount: unread ?? null,
      current: conversationId !== null && conversationId === activeConversationId,
    };
  });

  const rooms: CommandPaletteRoomInput[] = selectRooms(domain.state).map((room) => {
    const memberNames = selectActiveRoomMembers(domain.state, room.roomId).map(
      (member) => domain.state.bots[member.botId]?.name ?? member.botId,
    );
    const unread = domain.state.conversationReadStates[room.conversationId]?.unreadCount ?? null;
    return {
      roomId: room.roomId,
      name: room.name,
      conversationId: room.conversationId,
      memberNames,
      ...(room.projectId ? { projectName: projectTitles.get(room.projectId) } : {}),
      unreadCount: unread,
      current: room.conversationId === activeConversationId,
    };
  });

  const spaces: CommandPaletteSpaceInput[] = snapshot.spaces.map((space) => ({
    id: space.id,
    name: space.name,
    isDefault: space.isDefault,
    isActive: space.id === snapshot.activeSpaceId,
    viewCount: countLayoutViews(space.saved),
  }));

  const openResources = collectOpenResourcesFromLayout(
    snapshot.effectiveLayout,
    spaceStore.registry,
    translate,
  );

  const automations: CommandPaletteAutomationInput[] = [
    ...selectObservationRules(observation.state).map((rule): CommandPaletteAutomationInput => {
      const botName = rule.responsibleBotId
        ? (domain.state.bots[rule.responsibleBotId]?.name ?? rule.responsibleBotId)
        : null;
      const statusLabel =
        rule.status === "paused"
          ? translate(msg("Paused"))
          : rule.status === "awaiting_approval"
            ? translate(msg("Awaiting approval"))
            : rule.status === "revoked" || rule.status === "unbound"
              ? translate(msg("Inactive"))
              : translate(msg("Active"));
      return {
        id: rule.ruleId,
        kind: "rule",
        title: rule.action.subject,
        subtitle: botName
          ? translate(msg("Bot: {name}", { name: botName }))
          : translate(msg("Deterministic rule")),
        statusLabel,
        statusTone: rule.status === "awaiting_approval" ? "warning" : "secondary",
        ruleId: rule.ruleId,
        responsibleBotId: rule.responsibleBotId,
        keywords: botName ? [botName] : [],
      };
    }),
    ...selectObservationSubscriptions(observation.state).map(
      (subscription): CommandPaletteAutomationInput => ({
        id: subscription.subscriptionId,
        kind: "subscription",
        title: `${subscription.sourceKind}: ${subscription.targetKey}`,
        subtitle: translate(msg("Subscription ({status})", { status: subscription.status })),
        statusLabel:
          subscription.status === "paused"
            ? translate(msg("Paused"))
            : subscription.status === "revoked"
              ? translate(msg("Revoked"))
              : translate(msg("Active")),
        statusTone: subscription.status === "active" ? "info" : "secondary",
        subscriptionId: subscription.subscriptionId,
        keywords: [subscription.sourceKind, subscription.targetKey],
      }),
    ),
  ];

  const primaryProjectId = envProjects[0]?.id ?? null;
  const optionalViews = buildConnectedOptionalViews(
    spaceStore.registry,
    optionalViewsProp,
    primaryProjectId,
    translate,
  );

  const activeSpaceName = snapshot.activeSpace.isDefault
    ? gt("Default")
    : snapshot.activeSpace.name;

  return (
    <ExodusCommandPalette
      open={open}
      onOpenChange={onOpenChange}
      dataSource={{
        bots,
        rooms,
        spaces,
        openResources,
        automations,
        optionalViews,
        ...(currentTheme !== undefined ? { currentTheme } : {}),
        ...(extraCommands !== undefined ? { extraCommands } : {}),
      }}
      shortcutEnabled={shortcutEnabled}
      activeSpaceName={activeSpaceName}
      className={className}
      onSelectConversation={(conversationId, context) => {
        interactionStore.setExplicitTarget({ conversationId }, "command");
        handlers.onSelectConversation?.(conversationId, context);
      }}
      onSwitchSpace={(spaceId) => {
        spaceStore.switchSpace(spaceId);
        handlers.onSwitchSpace?.(spaceId);
      }}
      onCreateSpace={() => {
        if (handlers.onCreateSpace) {
          handlers.onCreateSpace();
          return;
        }
        spaceStore.createSpace({
          name: gt("Space {count}", { count: snapshot.spaces.length + 1 }),
          mode: "default",
        });
      }}
      onFocusOpenResource={(resource) => {
        spaceStore.activateView(resource.container, resource.identityKey, resource.paneIndex);
        if (resource.container === "resources") {
          spaceStore.setResourcesCollapsed(false);
        }
        handlers.onFocusOpenResource?.(resource);
      }}
      onOpenView={(resource, kind) => {
        if (handlers.onOpenView) {
          handlers.onOpenView(resource, kind);
          return;
        }
        spaceStore.openResourceInTemporaryLayer(resource);
      }}
      onOpenAutomation={(automation) => {
        if (handlers.onOpenAutomation) {
          handlers.onOpenAutomation(automation);
          return;
        }
        if (spaceStore.registry.isEnabled("automation")) {
          spaceStore.openResourceInTemporaryLayer({
            kind: "automation",
            ...(automation.ruleId !== undefined ? { ruleId: automation.ruleId } : {}),
          });
          return;
        }
        handlers.onOpenSettings?.("automations");
      }}
      onOpenSettings={handlers.onOpenSettings}
      onSwitchTheme={handlers.onSwitchTheme}
      onExecuteCustomCommand={handlers.onExecuteCustomCommand}
    />
  );
}
