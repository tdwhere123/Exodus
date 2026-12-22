import { selectIsOnboardingRequired, selectRestorableBots } from "@exodus/client-runtime/bot";
import { selectMainConversationForBot, selectRoomById } from "@exodus/client-runtime/conversation";
import { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import { type BotId, type EnvironmentId, type RoomId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import {
  lazy,
  Suspense,
  type ComponentProps,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { createForkAnchorL1Registration } from "~/domains/conversation/fork/connected/ConnectedForkAnchorCard";
import { useForkCreation } from "~/domains/conversation/fork/connected/ForkLayerView";
import {
  registerConversationRestartSummaryL1Card,
  registerDefaultRichContent,
} from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  type RichContentRegistry,
  defaultRichContentRegistry,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { FloatingComposerOverlay } from "~/domains/interaction/composer/ExodusComposer";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  useActiveInteractionTarget,
  useInteractionOwner,
} from "~/domains/interaction/target/useInteractionTarget";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import { ContactsIslandStrip } from "~/domains/relations/contacts/ContactsView";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { registerAutomationReportL1Card } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { PopoverCreateHandle } from "~/ui/overlays/popover";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { useTheme } from "~/appearance/useTheme";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import { ActivityColumnContext, createActivityColumn } from "~/space/layout/activityColumn";
import { countResourceViews, getSelectedGroupView } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { useProjects } from "~/environments/entities";
import { useWorkspaceAvatarUrl } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDispatchCommand, useExodusDomainProjection } from "~/environments/exodus";
import { Spinner } from "~/ui/layout/spinner";
import { registerDefaultShellViewLoaders } from "./workspace/shellViewLoaders";
import { LinuxWindowControls, linuxDesktopWindow } from "./LinuxWindowControls";
import {
  DesktopWindowShell,
  readDesktopWindowMode,
  useDesktopWindowSession,
} from "./DesktopWindowShell";
import { ExodusShell } from "./ExodusShell";
import { renderWorkspaceCompanion, WorkspaceRightDock } from "./workspace/WorkspaceRightDock";
import {
  DEFAULT_SETTINGS_SECTION,
  useWorkspaceSurfaceNavigation,
} from "./workspace/useWorkspaceSurfaceNavigation";
import {
  WorkspaceBotBatchResultCard,
  WorkspaceContactActions,
  WorkspaceCreationDialogs,
  WorkspaceSecondaryModals,
  type WorkspaceCreationKind,
} from "./workspace/WorkspaceCreationDialogs";
import { useCommandPaletteShortcut } from "./command-palette/ExodusCommandPalette";
import { resolveNextExodusTheme } from "./command-palette/commandPaletteEntries";

const LazyWorkspaceSettingsOverlay = lazy(() =>
  import("./workspace/WorkspaceSettingsOverlay").then((mod) => ({
    default: mod.WorkspaceSettingsOverlay,
  })),
);
const LazyConnectedExodusCommandPalette = lazy(() =>
  import("./command-palette/ConnectedExodusCommandPalette").then((mod) => ({
    default: mod.ConnectedExodusCommandPalette,
  })),
);
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
  revealWorkspaceConversation,
  openWorkspaceForkLayer,
  openWorkspaceInboxTarget,
  useWorkspaceViewOptions,
  useWorkspaceSettingsShortcut,
} from "./workspace/useExodusWorkspaceActions";
import {
  openWorkspaceResource,
  resolveDefaultBotConversationId,
  resolveRoomPreviewThread,
  resolveWorkspaceProjectId,
  toggleWorkspaceResources,
} from "./workspace/workspaceViewPool";

export { resolveDefaultBotConversationId };

const isTimelineBotBatchResultCard = Schema.is(TimelineBotBatchResultCard);
const workspaceLoading = (
  <div className="flex items-center justify-center p-4">
    <Spinner size="sm" tone="muted" />
  </div>
);

export function registerDefaultL1RichCards(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  if (registry.getL1Card("bot_batch_create_result") === undefined) {
    registry.registerL1Card({
      kind: "bot_batch_create_result",
      validate: isTimelineBotBatchResultCard,
      render: ({ card, context }) => (
        <WorkspaceBotBatchResultCard card={card} environmentId={context.environmentId ?? null} />
      ),
    });
  }
  registerConversationRestartSummaryL1Card(registry);
  if (registry.getL1Card("fork_cut_point") === undefined) {
    registry.registerL1Card(createForkAnchorL1Registration());
  }
  return registerAutomationReportL1Card(registry);
}

export function registerDefaultExodusWorkspaceResources(
  spaceStore = defaultSpaceStore,
  richContentRegistry: RichContentRegistry = defaultRichContentRegistry,
): void {
  registerDefaultShellViewLoaders();
  registerExodusViewManifests(spaceStore);
  registerDefaultRichContent(richContentRegistry);
  registerDefaultL1RichCards(richContentRegistry);
}

registerDefaultExodusWorkspaceResources();

function ExodusWorkspaceSession({ spaceId }: { readonly spaceId: string | null }) {
  useDesktopWindowSession(spaceId);
  const environmentId = usePrimaryEnvironmentId();
  const avatarUrl = useWorkspaceAvatarUrl(environmentId);
  const domainProjection = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "bindings",
    "currentBindings",
    "rooms",
    "roomMembers",
    "forks",
  ]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const activeTarget = useActiveInteractionTarget();
  const space = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  );
  const { effectiveLayout, revision } = space;

  const { theme, setTheme } = useTheme();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [rightDockSlot, setRightDockSlot] = useState<RightDockSlot>(null);
  const [onboardingDismissal, setOnboardingDismissal] = useState<
    | { readonly environmentKey: string; readonly kind: "created"; readonly botId: BotId }
    | { readonly environmentKey: string; readonly kind: "archives"; readonly revision: string }
    | null
  >(null);
  const [botConfigModal, setBotConfigModal] =
    useState<ComponentProps<typeof WorkspaceSecondaryModals>["botConfigModal"]>(null);
  const [roomManageDialog, setRoomManageDialog] = useState<
    ComponentProps<typeof WorkspaceSecondaryModals>["roomManageDialog"]
  >({ open: false, roomId: null });
  const [creationDialog, setCreationDialog] = useState<WorkspaceCreationKind | null>(null);
  const [automationModalState, setAutomationModalState] = useState<
    ComponentProps<typeof WorkspaceSecondaryModals>["automationModal"]
  >({ open: false, botId: null });
  const [fullscreenMode, setFullscreenMode] = useState<"off" | "activity" | "resource">("off");
  const targetOwner = useInteractionOwner(environmentId);
  const autoSelectedOwnerRef = useRef<string | null>(null);

  const currentEnvironmentKey = environmentId ?? "__none__";
  const onboardingRequired =
    domainProjection.status === "ready" && selectIsOnboardingRequired(domainProjection.state);
  const archivedBots = onboardingRequired ? selectRestorableBots(domainProjection.state) : [];
  const archiveRevision = JSON.stringify(
    archivedBots.map(({ botId, version }) => [botId, version]),
  );
  const onboardingDismissed =
    onboardingDismissal?.environmentKey === currentEnvironmentKey &&
    (onboardingDismissal.kind === "created"
      ? // Only bridge the create receipt until the Bot arrives in the projection.
        domainProjection.state.bots[onboardingDismissal.botId] === undefined
      : // Let users read/restore the current archives, not bypass subsequent archive cycles.
        archivedBots.length > 0 && onboardingDismissal.revision === archiveRevision);
  const showOnboarding = onboardingRequired && !onboardingDismissed;
  const { openViews, settingsRoute, settingsSection, setSettingsSection, shellSurfaceProps } =
    useWorkspaceSurfaceNavigation(environmentId, showOnboarding);

  useCommandPaletteShortcut({
    open: commandPaletteOpen,
    onOpenChange: setCommandPaletteOpen,
    enabled: !showOnboarding && !shellSurfaceProps.capabilitiesOpen,
  });
  useWorkspaceSettingsShortcut(() => {
    if (showOnboarding) return;
    setCommandPaletteOpen(false);
    setSettingsSection(settingsRoute ?? DEFAULT_SETTINGS_SECTION);
  });

  const activeConversationId = activeTarget?.conversationId ?? null;
  const displayedConversationId = space.viewConversationId ?? activeConversationId;
  const domainState = domainProjection.state;
  const activeConversation =
    displayedConversationId === null ? null : domainState.conversations[displayedConversationId];
  const { handleCreateFork, originBinding, originThread } = useForkCreation({
    activeConversation,
    dispatchCommand,
    domainState,
    environmentId,
    captureFocus: captureWorkspaceFocus,
    onFocusConversation: (conversationId) => {
      if (openWorkspaceForkLayer(conversationId)) setRightDockSlot(null);
    },
  });

  const registeredProjects = projects.filter((project) => !project.isScratch);
  const boundProjectId = resolveWorkspaceProjectId(domainState, activeConversation);
  const projectId = projects.some((project) => project.id === boundProjectId && project.isScratch)
    ? null
    : boundProjectId;
  const openResource = (resource: ResourceRef, persist = false) => {
    if (openWorkspaceResource(defaultSpaceStore, resource, persist)) {
      setRightDockSlot(null);
      setSettingsSection(null);
    }
  };
  const openBotConfig = (
    botId: BotId,
    initialSection: NonNullable<BotConfigModalProps["initialSection"]> = "general",
  ) => {
    // The gear unmounts with the card. Let Dialog remember its persistent trigger instead.
    if (rightDockSlot === "companion" && activeConversation?.kind !== "room") {
      const trigger =
        activeConversation?.kind === "fork"
          ? `[data-slot="fork-layer-view"][data-fork-conversation-id="${CSS.escape(activeConversation.conversationId)}"] button[data-slot="fork-source"]`
          : 'button[data-slot="conversation-header-subject"][aria-pressed="true"]:is([aria-expanded="true"],:not([aria-expanded]))';
      document.querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true });
    }
    setBotConfigModal({
      botId,
      initialSection,
      ...(activeConversation?.kind === "fork" && activeConversation.botId === botId
        ? { skillForkId: activeConversation.conversationId }
        : {}),
    });
    setRightDockSlot(null);
  };
  const { viewPool, addableViews, optionalViews, freeformDocking, onConversationPointerDown } =
    useWorkspaceViewOptions({
      activeConversationId,
      domainState: domainProjection.status === "ready" ? domainState : null,
      environmentId,
      projectId,
      registeredProjects,
      space,
      threadId:
        activeConversation?.kind === "room"
          ? resolveRoomPreviewThread(domainState, activeConversation.roomId)
          : originBinding?.status === "valid"
            ? originBinding.threadId
            : null,
      onOpenResource: openResource,
      onRequireProject: () => {
        if (registeredProjects.length === 0) {
          setSettingsSection("projects");
          setRightDockSlot(null);
        } else if (activeConversation?.kind === "room") {
          setRoomManageDialog({ open: true, roomId: activeConversation.roomId });
          setRightDockSlot(null);
        } else if (activeConversation?.kind === "main" || activeConversation?.kind === "fork") {
          openBotConfig(activeConversation.botId, "access");
        } else {
          setSettingsSection("projects");
          setRightDockSlot(null);
        }
      },
    });
  const canOpenBatchBot = (receiptEnvironmentId: EnvironmentId, botId: BotId) =>
    domainProjection.status === "ready" &&
    receiptEnvironmentId === environmentId &&
    domainState.bots[botId]?.deletionBarrierAt === null &&
    selectMainConversationForBot(domainState, botId) !== null;
  const selectBot = (botId: BotId) => {
    const conversation = selectMainConversationForBot(domainState, botId);
    if (!conversation) return false;
    focusWorkspaceConversation(conversation.conversationId);
    return true;
  };
  const openRoomCompanion = (roomId: RoomId) => {
    const room = selectRoomById(domainState, roomId);
    if (!room) return;
    focusWorkspaceConversation(room.conversationId);
    setRightDockSlot("companion");
  };
  const companionContent = renderWorkspaceCompanion({
    activeConversation,
    environmentId,
    projection: originThread?.projection,
    workspaceLoading,
    viewPool,
    openBotConfig,
    selectBot,
    setRightDockSlot,
    setSettingsSection,
    openResource,
    handleCreateFork,
    createAutomation: (botId) => setAutomationModalState({ open: true, botId }),
    inspectAutomation: (ruleId) =>
      defaultSpaceStore.openResourceInTemporaryLayer({ kind: "automation", ruleId }),
  });

  const toggleCompanion = () =>
    setRightDockSlot((current) => (current === "companion" ? null : "companion"));
  const inboxInNavigation = effectiveLayout.navigation.view?.resource.kind === "contacts";
  const [handle] = useState(() => PopoverCreateHandle());
  const island =
    inboxInNavigation && activeConversation?.kind === "main"
      ? { botId: activeConversation.botId, handle }
      : undefined;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- selects the first available Bot's Main conversation once per verified subject when ready with no active target
  useEffect(() => {
    if (domainProjection.status !== "ready" || showOnboarding) return;
    if (targetOwner === null || autoSelectedOwnerRef.current === targetOwner) return;
    if (activeTarget !== null || defaultInteractionTargetStore.getActiveTarget() !== null) {
      autoSelectedOwnerRef.current = targetOwner;
      return;
    }
    const defaultConversationId = resolveDefaultBotConversationId(domainProjection.state);
    if (defaultConversationId === null) return;
    autoSelectedOwnerRef.current = targetOwner;
    defaultInteractionTargetStore.setExplicitTarget(
      { conversationId: defaultConversationId },
      "command",
    );
  }, [activeTarget, targetOwner, domainProjection.state, domainProjection.status, showOnboarding]);

  const activeExtraView = getSelectedGroupView(effectiveLayout.activity.extras);
  const effectiveFullscreenMode =
    fullscreenMode === "resource" && space.effectivePresentation !== "focus"
      ? "off"
      : fullscreenMode;
  const fullscreenActive =
    effectiveFullscreenMode !== "off" || space.effectivePresentation === "focus";
  const fullscreenResourceActive =
    !showOnboarding &&
    !shellSurfaceProps.settingsOpen &&
    !shellSurfaceProps.capabilitiesOpen &&
    ((effectiveFullscreenMode === "activity" &&
      activeExtraView !== null &&
      activeExtraView.resource.kind !== "conversation") ||
      space.effectivePresentation === "focus");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Escape exits activity fullscreen when no modal or editor consumes it
  useEffect(() => {
    if (effectiveFullscreenMode !== "activity") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat)
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, [contenteditable="true"], .cm-editor, .xterm, [role="dialog"], [role="menu"], [role="listbox"], [data-slot="floating-composer"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      setFullscreenMode("off");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [effectiveFullscreenMode]);

  const toggleWorkspaceFullscreen = () => {
    if (fullscreenActive) {
      if (space.effectivePresentation === "focus") {
        defaultSpaceStore.popTemporaryLayer();
      }
      setFullscreenMode("off");
      return;
    }
    setRightDockSlot(null);
    if (activeExtraView !== null && activeExtraView.resource.kind !== "conversation") {
      setFullscreenMode("activity");
      return;
    }
    if (
      !effectiveLayout.resources.collapsed &&
      countResourceViews(effectiveLayout.resources) > 0 &&
      defaultSpaceStore.openFocusMode()
    ) {
      setFullscreenMode("resource");
      return;
    }
    setFullscreenMode("activity");
  };

  return (
    <WorkspaceContactActions
      value={{
        onCreate: setCreationDialog,
        onConversationPointerDown,
        canOpenBotConversation: canOpenBatchBot,
        onOpenBotConversation: (receiptEnvironmentId, botId) => {
          if (
            receiptEnvironmentId === readPrimaryEnvironmentId() &&
            canOpenBatchBot(receiptEnvironmentId, botId) &&
            selectBot(botId)
          )
            setRightDockSlot(null);
        },
        onOpenBotCompanion: (botId) => {
          if (selectBot(botId)) setRightDockSlot("companion");
        },
        onOpenRoomCompanion: openRoomCompanion,
        onOpenRoomConfig: (roomId) => {
          setRoomManageDialog({ open: true, roomId });
          setRightDockSlot(null);
        },
        ...(inboxInNavigation && {
          inbox: {
            open: rightDockSlot === "inbox",
            onOpenChange: (open: boolean) => setRightDockSlot(open ? "inbox" : null),
          },
        }),
        island,
        companionOpen: rightDockSlot === "companion",
        onToggleCompanion: toggleCompanion,
        onOpenModelSettings: () => {
          setSettingsSection("models");
          setRightDockSlot(null);
        },
      }}
    >
      <ExodusShell
        theme={theme}
        windowControlsSlot={linuxDesktopWindow() ? <LinuxWindowControls /> : undefined}
        activeConversationId={activeConversationId}
        {...shellSurfaceProps}
        avatarUrl={avatarUrl}
        addableViews={addableViews}
        freeformDocking={{ ...freeformDocking, onManageViews: openViews }}
        fullscreenMode={effectiveFullscreenMode}
        floatingOverlaySlot={
          showOnboarding ? null : (
            <FloatingComposerOverlay
              environmentId={environmentId}
              fullscreenResourceActive={fullscreenResourceActive}
            />
          )
        }
        renderNavigationIslandSummary={({ edge, expanded, toggle, close }) => (
          <ContactsIslandStrip
            variant={edge === "bottom" ? "dock" : "island"}
            environmentId={environmentId}
            expanded={expanded}
            onToggleExpand={toggle}
            onSelectConversation={(conversationId) => {
              focusWorkspaceConversation(conversationId);
              close();
            }}
            onOpenInbox={() => setRightDockSlot("inbox")}
          />
        )}
        topBarTrailingSlot={
          <WorkspaceRightDock
            inboxInNavigation={inboxInNavigation}
            activeSlot={rightDockSlot}
            onActiveSlotChange={setRightDockSlot}
            companionContent={companionContent}
            environmentId={environmentId}
            onOpenResource={openWorkspaceInboxTarget}
            islandHandle={island?.handle}
            showOnboarding={showOnboarding}
            toggleCompanion={toggleCompanion}
            conversationKind={activeConversation?.kind}
            hasProject={projectId !== null}
            resources={effectiveLayout.resources}
            fullscreenActive={fullscreenActive}
            onToggleFullscreen={toggleWorkspaceFullscreen}
            onToggleWorkbench={() => {
              if (fullscreenActive) {
                if (space.effectivePresentation === "focus") defaultSpaceStore.popTemporaryLayer();
                setFullscreenMode("off");
              }
              toggleWorkspaceResources(defaultSpaceStore, viewPool);
            }}
          />
        }
        commandPaletteSlot={
          commandPaletteOpen && !showOnboarding ? (
            <Suspense fallback={null}>
              <LazyConnectedExodusCommandPalette
                open
                onOpenChange={setCommandPaletteOpen}
                environmentId={environmentId}
                spaceStore={defaultSpaceStore}
                interactionStore={defaultInteractionTargetStore}
                currentTheme={theme}
                shortcutEnabled={false}
                optionalViews={optionalViews}
                onBeforeNavigate={() => setSettingsSection(null)}
                onSelectConversation={(conversationId) =>
                  revealWorkspaceConversation(conversationId)
                }
                onCreateBot={() => setCreationDialog("bot")}
                onCreateRoom={() => setCreationDialog("room")}
                onOpenView={(resource) => openResource(resource)}
                onOpenSettings={(section = DEFAULT_SETTINGS_SECTION, row) =>
                  setSettingsSection(row ? { section, row } : section)
                }
                onOpenCapabilities={shellSurfaceProps.onOpenCapabilities}
                onSwitchTheme={(nextTheme) => setTheme(nextTheme ?? resolveNextExodusTheme(theme))}
              />
            </Suspense>
          ) : null
        }
        renderSettingsOverlay={() => (
          <Suspense fallback={workspaceLoading}>
            <LazyWorkspaceSettingsOverlay
              onManageViews={openViews}
              environmentId={environmentId}
              activeSection={settingsSection ?? DEFAULT_SETTINGS_SECTION}
              route={settingsRoute}
              selectSection={setSettingsSection}
              workspaceLoading={workspaceLoading}
            />
          </Suspense>
        )}
      >
        {showOnboarding ? (
          <ConnectedOnboardingFlow
            key={currentEnvironmentKey}
            environmentId={environmentId}
            showWordmark={false}
            onOpenProviderSettings={() => setSettingsSection("models")}
            onRestoreBackup={() =>
              setSettingsSection({ section: "backup", row: "restore-archive" })
            }
            {...(archivedBots.length === 0
              ? {}
              : {
                  onViewArchivedBots: () => {
                    if (readPrimaryEnvironmentId() !== environmentId) return;
                    setOnboardingDismissal({
                      kind: "archives",
                      environmentKey: currentEnvironmentKey,
                      revision: archiveRevision,
                    });
                  },
                })}
            onCompleted={(botId, conversationId) => {
              if (readPrimaryEnvironmentId() !== environmentId) return;
              setOnboardingDismissal({
                kind: "created",
                environmentKey: currentEnvironmentKey,
                botId,
              });
              if (
                conversationId !== undefined &&
                defaultInteractionTargetStore.getActiveTarget() === activeTarget &&
                defaultSpaceStore.getSnapshot().revision === revision
              ) {
                focusWorkspaceConversation(conversationId);
              }
            }}
          />
        ) : undefined}
      </ExodusShell>
      <WorkspaceCreationDialogs open={creationDialog} onOpenChange={setCreationDialog} />
      <WorkspaceSecondaryModals
        environmentId={environmentId}
        domainState={domainState}
        botConfigModal={botConfigModal}
        onCloseBotConfig={() => setBotConfigModal(null)}
        onOpenBotConfig={openBotConfig}
        roomManageDialog={roomManageDialog}
        onCloseRoomManage={() => setRoomManageDialog((current) => ({ ...current, open: false }))}
        automationModal={automationModalState}
        onCloseAutomationModal={() =>
          setAutomationModalState((current) => ({ ...current, open: false }))
        }
      />
    </WorkspaceContactActions>
  );
}

export function ExodusAppWorkspace() {
  const [column] = useState(createActivityColumn);
  const search = typeof window === "undefined" ? "" : window.location.search;
  const mode = readDesktopWindowMode(search);
  if (mode.kind === "popout" || mode.kind === "quick-composer") {
    return <DesktopWindowShell mode={mode} />;
  }
  return (
    <ActivityColumnContext value={column}>
      <ExodusWorkspaceSession spaceId={mode.kind === "space" ? mode.spaceId : null} />
    </ActivityColumnContext>
  );
}
