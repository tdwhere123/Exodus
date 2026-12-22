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
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { msg, useGT, useMessages } from "gt-react";
import { useSyncExternalStore } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import type { MessageResolver } from "~/i18n/messages";
import { getActivePaneView, resourcePanes, type SpaceLayout } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { describeResourceTitle, type ViewRegistry } from "~/space/viewRegistry";
import { useProjects } from "~/environments/entities";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection, useExodusObservationProjection } from "~/environments/exodus";
import {
  buildWorkspaceViewPool,
  openWorkspaceResource,
  resolveWorkspaceProjectId,
} from "../workspace/workspaceViewPool";
import type {
  CommandPaletteAutomationInput,
  CommandPaletteBotInput,
  CommandPaletteOpenResourceInput,
  CommandPaletteRoomInput,
  CommandPaletteSpaceInput,
  ConnectedExodusCommandPaletteProps,
} from "./commandPaletteTypes";
import { ExodusCommandPalette } from "./ExodusCommandPalette";

function countLayoutViews(layout: SpaceLayout): number {
  let count = layout.activity.extras.views.length;
  for (const pane of resourcePanes(layout.resources)) {
    count += pane.views.length;
  }
  return count;
}

function describeOpenResourceSubtitle(
  ref: ResourceRef,
  projectTitles: ReadonlyMap<string, string>,
): string | undefined {
  const projectLabel = "projectId" in ref ? projectTitles.get(ref.projectId) : undefined;
  switch (ref.kind) {
    case "file":
      return projectLabel ? `${projectLabel} / ${ref.path}` : ref.path;
    case "diff":
    case "git":
    case "pr":
    case "issue":
      return projectLabel;
    case "workflow":
      return ref.workflow ? ref.runId : undefined;
    case "automation":
      return ref.ruleId;
    default:
      return undefined;
  }
}

function collectOpenResourcesFromLayout(
  layout: SpaceLayout,
  registry: ViewRegistry,
  translate: MessageResolver,
  projectTitles: ReadonlyMap<string, string>,
): readonly CommandPaletteOpenResourceInput[] {
  const openResources: CommandPaletteOpenResourceInput[] = [];

  for (const view of layout.activity.extras.views) {
    const manifest = registry.get(view.resource.kind);
    const subtitle = describeOpenResourceSubtitle(view.resource, projectTitles);
    openResources.push({
      identityKey: view.identityKey,
      resource: view.resource,
      title: manifest
        ? manifest.title(view.resource, translate)
        : describeResourceTitle(view.resource, translate),
      ...(subtitle ? { subtitle } : {}),
      container: "activity",
      isActive: layout.activity.extras.activeKey === view.identityKey,
    });
  }

  resourcePanes(layout.resources).forEach((pane, index) => {
    const paneIndex = index;
    for (const view of pane.views) {
      const manifest = registry.get(view.resource.kind);
      const subtitle = describeOpenResourceSubtitle(view.resource, projectTitles);
      openResources.push({
        identityKey: view.identityKey,
        resource: view.resource,
        title: manifest
          ? manifest.title(view.resource, translate)
          : describeResourceTitle(view.resource, translate),
        ...(subtitle ? { subtitle } : {}),
        container: "resources",
        paneIndex,
        isActive: getActivePaneView(pane) === view,
      });
    }
  });

  return openResources;
}

function automationEntries(
  domain: ReturnType<typeof useExodusDomainProjection>,
  observation: ReturnType<typeof useExodusObservationProjection>,
  translate: MessageResolver,
) {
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
      (subscription): CommandPaletteAutomationInput => {
        const statusLabel =
          subscription.status === "paused"
            ? translate(msg("Paused"))
            : subscription.status === "revoked"
              ? translate(msg("Revoked"))
              : translate(msg("Active"));
        return {
          id: subscription.subscriptionId,
          kind: "subscription",
          title: `${subscription.sourceKind}: ${subscription.targetKey}`,
          subtitle: translate(msg("Subscription · {status}", { status: statusLabel })),
          statusLabel,
          statusTone: "secondary",
          subscriptionId: subscription.subscriptionId,
          keywords: [subscription.sourceKind, subscription.targetKey],
        };
      },
    ),
  ];
  return automations;
}

function usePaletteData({
  environmentId: environmentIdProp,
  spaceStore = defaultSpaceStore,
  interactionStore = defaultInteractionTargetStore,
  optionalViews: optionalViewsProp,
}: ConnectedExodusCommandPaletteProps) {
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
      avatar: bot.avatar,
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
    projectTitles,
  );

  const targetId = snapshot.viewConversationId ?? activeConversationId;
  const projectId = resolveWorkspaceProjectId(
    domain.state,
    targetId === null ? null : domain.state.conversations[targetId],
  );
  const optionalViews =
    optionalViewsProp?.filter(
      (view) =>
        view.enabled &&
        (!spaceStore.registry.get(view.kind) || spaceStore.registry.isEnabled(view.kind)),
    ) ??
    buildWorkspaceViewPool(spaceStore.registry, snapshot, projectId, translate).map((view) => ({
      ...view,
      enabled: true,
    }));
  return {
    snapshot,
    bots,
    rooms,
    spaces,
    openResources,
    optionalViews,
    automations: automationEntries(domain, observation, translate),
  };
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
  onBeforeNavigate,
  className,
  canOpenExtensions,
  ...handlers
}: ConnectedExodusCommandPaletteProps) {
  const gt = useGT();
  const { snapshot, ...dataSource } = usePaletteData({
    open,
    onOpenChange,
    environmentId: environmentIdProp,
    spaceStore,
    interactionStore,
    optionalViews: optionalViewsProp,
  });
  const activeSpaceName = snapshot.activeSpace.isDefault
    ? gt("Default")
    : snapshot.activeSpace.name;
  const nav =
    <A extends unknown[]>(fn?: (...args: A) => void) =>
    (...args: A) => {
      onBeforeNavigate?.();
      fn?.(...args);
    };

  return (
    <ExodusCommandPalette
      open={open}
      onOpenChange={onOpenChange}
      dataSource={{
        ...dataSource,
        canOpenExtensions,
        canCreateBot: handlers.onCreateBot !== undefined,
        canCreateRoom: handlers.onCreateRoom !== undefined,
        ...(currentTheme !== undefined ? { currentTheme } : {}),
        ...(extraCommands !== undefined ? { extraCommands } : {}),
      }}
      shortcutEnabled={shortcutEnabled}
      activeSpaceName={activeSpaceName}
      className={className}
      onSelectConversation={nav((conversationId, context) => {
        interactionStore.setExplicitTarget({ conversationId }, "command");
        spaceStore.activateView("activity", null);
        handlers.onSelectConversation?.(conversationId, context);
      })}
      onSwitchSpace={nav((spaceId) => {
        spaceStore.switchSpace(spaceId);
        handlers.onSwitchSpace?.(spaceId);
      })}
      onCreateSpace={nav(() =>
        handlers.onCreateSpace
          ? handlers.onCreateSpace()
          : spaceStore.createSpace({
              name: gt("Space {count}", { count: snapshot.spaces.length + 1 }),
              mode: "current",
            }),
      )}
      onCreateBot={handlers.onCreateBot ? nav(handlers.onCreateBot) : undefined}
      onCreateRoom={handlers.onCreateRoom ? nav(handlers.onCreateRoom) : undefined}
      onFocusOpenResource={nav((resource) => {
        spaceStore.activateView(resource.container, resource.identityKey, resource.paneIndex);
        if (resource.container === "resources") spaceStore.setResourcesCollapsed(false);
        handlers.onFocusOpenResource?.(resource);
      })}
      onOpenView={nav((resource, kind) =>
        handlers.onOpenView
          ? handlers.onOpenView(resource, kind)
          : openWorkspaceResource(spaceStore, resource),
      )}
      onOpenAutomation={nav((automation) => {
        if (handlers.onOpenAutomation) return handlers.onOpenAutomation(automation);
        if (
          automation.automationKind === "subscription" &&
          automation.subscriptionId !== undefined &&
          spaceStore.registry.isEnabled("activity-feed")
        ) {
          return spaceStore.openResourceInTemporaryLayer({
            kind: "activity-feed",
            filter: { subscriptionId: automation.subscriptionId },
          });
        }
        if (spaceStore.registry.isEnabled("automation")) {
          return spaceStore.openResourceInTemporaryLayer({
            kind: "automation",
            ...(automation.ruleId !== undefined ? { ruleId: automation.ruleId } : {}),
          });
        }
        handlers.onOpenSettings?.("automations");
      })}
      onOpenCapabilities={
        handlers.onOpenCapabilities ? nav(handlers.onOpenCapabilities) : undefined
      }
      onOpenSettings={handlers.onOpenSettings}
      onSwitchTheme={handlers.onSwitchTheme}
      onExecuteCustomCommand={
        handlers.onExecuteCustomCommand ? nav(handlers.onExecuteCustomCommand) : undefined
      }
    />
  );
}
