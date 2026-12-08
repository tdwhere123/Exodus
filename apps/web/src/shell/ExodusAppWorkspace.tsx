import { selectIsOnboardingRequired, selectRestorableBots } from "@exodus/client-runtime/bot";
import { selectMainConversationForBot, selectRoomById } from "@exodus/client-runtime/conversation";
import { pendingAttentionItems } from "@exodus/client-runtime/work";
import { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import {
  WorkItemId,
  type BotId,
  type ConversationId,
  type EnvironmentId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";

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
import { ConnectedRoomCompanionCard } from "~/domains/conversation/room/connected/ConnectedRoomCompanionCard";
import {
  ComposerPlacementToggle,
  FloatingComposerOverlay,
} from "~/domains/interaction/composer/ExodusComposer";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { SettingsRowNavigation, SettingsSectionId } from "~/domains/settings/settingsTypes";
import { registerAutomationReportL1Card } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { bindActivityDock, useActivityRightDock } from "~/domains/work/inbox/ConnectedInboxHost";
import { ConnectedInboxHost } from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { useTheme } from "~/appearance/useTheme";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import { countResourceViews } from "~/space/spaceLayout";
import { defaultSpaceStore } from "~/space/spaceStore";
import { useProjects } from "~/state/entities";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/state/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/state/exodus";
import { IdentificationCard } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { LinuxWindowControls, linuxDesktopWindow } from "./LinuxWindowControls";
import {
  DesktopWindowShell,
  readDesktopWindowMode,
  useDesktopWindowSession,
} from "./DesktopWindowShell";

import { ExodusShell } from "./ExodusShell";
import { WorkbenchToggle } from "./ShellTopBar";
import { WorkspaceBotCompanion } from "./workspace/WorkspaceBotCompanion";
import {
  WorkspaceBotBatchResultCard,
  WorkspaceContactActions,
  WorkspaceCreationDialogs,
  WorkspaceSecondaryModals,
  type WorkspaceCreationKind,
} from "./workspace/WorkspaceCreationDialogs";
import { ConnectedExodusCommandPalette } from "./command-palette/ConnectedExodusCommandPalette";
import { useCommandPaletteShortcut } from "./command-palette/ExodusCommandPalette";
import { resolveNextExodusTheme } from "./command-palette/commandPaletteEntries";
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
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

const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "profile";
const isTimelineBotBatchResultCard = Schema.is(TimelineBotBatchResultCard);
const workspaceLoading = (
  <div className="flex items-center justify-center p-4">
    <Spinner size="sm" tone="muted" />
  </div>
);

const LazyGlobalAutomations = lazy(() =>
  import("~/domains/work/automation/connected/AutomationResourceView").then((mod) => ({
    default: mod.ConnectedGlobalAutomations,
  })),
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
  if (registry.getL1Card("automation_report") === undefined) {
    registerAutomationReportL1Card(registry);
  }
  return registry;
}

export function registerDefaultExodusWorkspaceResources(
  spaceStore = defaultSpaceStore,
  richContentRegistry: RichContentRegistry = defaultRichContentRegistry,
): void {
  registerExodusViewManifests(spaceStore);
  registerDefaultRichContent(richContentRegistry);
  registerDefaultL1RichCards(richContentRegistry);
}

registerDefaultExodusWorkspaceResources();

function ExodusWorkspaceSession({ spaceId }: { readonly spaceId: string | null }) {
  useDesktopWindowSession(spaceId);
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(environmentId);
  const observationProjection = useExodusObservationProjection(environmentId);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const activeTarget = useActiveInteractionTarget();
  const space = useSyncExternalStore(
    defaultSpaceStore.subscribe,
    defaultSpaceStore.getSnapshot,
    defaultSpaceStore.getSnapshot,
  );
  const { effectiveLayout, revision } = space;

  const { theme, setTheme } = useTheme();
  const projects = useProjects();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsRoute, setSettingsSection] = useState<
    SettingsSectionId | SettingsRowNavigation | null
  >(null);
  const settingsSection =
    typeof settingsRoute === "object" ? (settingsRoute?.section ?? null) : settingsRoute;
  const [rightDockSlot, setRightDockSlot] = useState<RightDockSlot>(null);
  const [onboardingDismissal, setOnboardingDismissal] = useState<
    | { readonly environmentKey: string; readonly kind: "created"; readonly botId: BotId }
    | { readonly environmentKey: string; readonly kind: "archives"; readonly revision: string }
    | null
  >(null);
  const [botConfigModal, setBotConfigModal] = useState<{
    botId: BotId;
    initialSection: NonNullable<BotConfigModalProps["initialSection"]>;
    skillForkId?: ConversationId;
  } | null>(null);
  const [roomManageDialog, setRoomManageDialog] = useState<{
    readonly open: boolean;
    readonly roomId: RoomId | null;
  }>({ open: false, roomId: null });
  const [creationDialog, setCreationDialog] = useState<WorkspaceCreationKind | null>(null);
  const [automationModalState, setAutomationModalState] = useState<{
    readonly open: boolean;
    readonly botId: BotId | null;
  }>({ open: false, botId: null });
  const autoSelectedEnvKeyRef = useRef<string | null>(null);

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

  useCommandPaletteShortcut({
    open: commandPaletteOpen,
    onOpenChange: setCommandPaletteOpen,
    enabled: !showOnboarding,
  });
  useWorkspaceSettingsShortcut(() => {
    if (showOnboarding) return;
    setCommandPaletteOpen(false);
    setSettingsSection((current) => current ?? DEFAULT_SETTINGS_SECTION);
  });

  const activeConversationId = activeTarget?.conversationId ?? null;
  const activityTabs = effectiveLayout.activity.extras;
  const activityResource = activityTabs.views.find(
    (view) => view.identityKey === activityTabs.activeKey,
  )?.resource;
  const displayedConversationId =
    activityResource?.kind === "conversation"
      ? activityResource.conversationId
      : activeConversationId;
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
      if (openWorkspaceForkLayer(conversationId, gt("Fork branch"))) setRightDockSlot(null);
    },
  });

  const registeredProjects = projects.filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const boundProjectId = resolveWorkspaceProjectId(domainState, activeConversation);
  const projectId = projects.some(
    (project) =>
      project.environmentId === environmentId && project.id === boundProjectId && project.isScratch,
  )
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
    setBotConfigModal({
      botId,
      initialSection,
      ...(activeConversation?.kind === "fork" && activeConversation.botId === botId
        ? { skillForkId: activeConversation.conversationId }
        : {}),
    });
    setRightDockSlot(null);
  };
  const { viewPool, addableViews, optionalViews, extraCommands, onExecuteCustomCommand } =
    useWorkspaceViewOptions({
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
  const openPersona = (botId: BotId) => openBotConfig(botId, "persona");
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
  const openWorker = (workerId: string) =>
    openResource({ kind: "background-work", filter: { workItemId: WorkItemId.make(workerId) } });

  let companionContent = null;
  if (activeConversation?.kind === "room") {
    companionContent = (
      <ConnectedRoomCompanionCard
        roomId={activeConversation.roomId}
        environmentId={environmentId}
        onConfigureMember={openBotConfig}
        onSelectMember={(botId) => {
          if (selectBot(botId)) setRightDockSlot(null);
        }}
        onOpenWorker={openWorker}
      />
    );
  } else if (activeConversation?.kind === "main" || activeConversation?.kind === "fork") {
    companionContent = (
      <Suspense fallback={workspaceLoading}>
        <WorkspaceBotCompanion
          key={JSON.stringify([environmentId, activeConversation.botId])}
          botId={activeConversation.botId}
          environmentId={environmentId}
          skillForkId={
            activeConversation.kind === "fork" ? activeConversation.conversationId : undefined
          }
          projection={originThread?.projection}
          onManageBot={openBotConfig}
          onSelectModel={() => {
            setSettingsSection("models");
            setRightDockSlot(null);
          }}
          onSelectProject={() => {
            const projectView = viewPool.find(({ kind }) => kind === "file" || kind === "git");
            if (projectView) openResource(projectView.resource);
            else {
              setSettingsSection("projects");
              setRightDockSlot(null);
            }
          }}
          onBindProject={(botId) => openBotConfig(botId, "access")}
          onSelectSkill={() => openBotConfig(activeConversation.botId, "skills")}
          onOpenPersona={openPersona}
          onOpenPersonaHistory={openPersona}
          onCreateFork={() => handleCreateFork()}
          onCreateAutomation={(botId) => {
            setAutomationModalState({ open: true, botId });
            setRightDockSlot(null);
          }}
          onInspectAutomationRule={(ruleId) => {
            defaultSpaceStore.openResourceInTemporaryLayer({ kind: "automation", ruleId });
            setRightDockSlot(null);
          }}
          onOpenInboxApproval={() => setRightDockSlot("inbox")}
          onOpenWorker={openWorker}
        />
      </Suspense>
    );
  }

  const observationState = observationProjection.state;
  const pendingCount = pendingAttentionItems({ domainState, observationState }).length;
  const hasOpenResources = countResourceViews(effectiveLayout.resources) > 0;
  const showWorkbenchToggle =
    activeConversation?.kind === "main" ||
    activeConversation?.kind === "room" ||
    projectId !== null ||
    hasOpenResources;
  const toggleCompanion = () =>
    setRightDockSlot((current) => (current === "companion" ? null : "companion"));
  const dockOpen =
    rightDockSlot !== null && (rightDockSlot !== "companion" || companionContent !== null);
  const activityDock = useActivityRightDock(dockOpen);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- selects the first available Bot's Main conversation once per environment when ready with no active target
  useEffect(() => {
    if (domainProjection.status !== "ready" || showOnboarding) return;
    if (autoSelectedEnvKeyRef.current === currentEnvironmentKey) return;
    if (activeTarget !== null || defaultInteractionTargetStore.getActiveTarget() !== null) {
      autoSelectedEnvKeyRef.current = currentEnvironmentKey;
      return;
    }
    const defaultConversationId = resolveDefaultBotConversationId(domainProjection.state);
    if (defaultConversationId === null) return;
    autoSelectedEnvKeyRef.current = currentEnvironmentKey;
    defaultInteractionTargetStore.setExplicitTarget(
      { conversationId: defaultConversationId },
      "command",
    );
  }, [
    activeTarget,
    currentEnvironmentKey,
    domainProjection.state,
    domainProjection.status,
    showOnboarding,
  ]);

  return (
    <WorkspaceContactActions
      value={{
        onCreate: setCreationDialog,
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
        pendingCount={pendingCount}
        onboardingMode={showOnboarding}
        onOpenPending={() => setRightDockSlot((current) => (current === "inbox" ? null : "inbox"))}
        onSettingsOpenChange={(open) => setSettingsSection(open ? DEFAULT_SETTINGS_SECTION : null)}
        addableViews={addableViews}
        topBarTrailingSlot={
          <ConnectedInboxHost
            activeSlot={
              companionContent === null && rightDockSlot === "companion" ? null : rightDockSlot
            }
            onActiveSlotChange={setRightDockSlot}
            companionContent={companionContent}
            environmentId={environmentId}
            onOpenResource={openWorkspaceInboxTarget}
            dock={bindActivityDock(activityDock)}
            renderAnchor={(inboxAnchor) => (
              <>
                {showOnboarding ? null : <ComposerPlacementToggle />}
                {inboxAnchor}
                {companionContent !== null ? (
                  <button
                    type="button"
                    data-ex-topbar-btn=""
                    aria-label={gt("Companion Card")}
                    aria-expanded={rightDockSlot === "companion"}
                    onClick={toggleCompanion}
                  >
                    <IdentificationCard size={16} aria-hidden="true" />
                  </button>
                ) : null}
                {showWorkbenchToggle ? (
                  <WorkbenchToggle
                    open={!effectiveLayout.resources.collapsed}
                    onToggle={() => toggleWorkspaceResources(defaultSpaceStore, viewPool)}
                  />
                ) : null}
              </>
            )}
          />
        }
        commandPaletteOpen={commandPaletteOpen && !showOnboarding}
        onCommandPaletteOpenChange={setCommandPaletteOpen}
        renderCommandPalette={() => (
          <ConnectedExodusCommandPalette
            open={commandPaletteOpen && !showOnboarding}
            onOpenChange={setCommandPaletteOpen}
            environmentId={environmentId}
            spaceStore={defaultSpaceStore}
            interactionStore={defaultInteractionTargetStore}
            currentTheme={theme}
            shortcutEnabled={false}
            optionalViews={optionalViews}
            extraCommands={extraCommands}
            onBeforeNavigate={() => setSettingsSection(null)}
            onExecuteCustomCommand={onExecuteCustomCommand}
            onCreateBot={() => setCreationDialog("bot")}
            onCreateRoom={() => setCreationDialog("room")}
            onOpenView={(resource) => openResource(resource)}
            onOpenSettings={(section = DEFAULT_SETTINGS_SECTION, row) =>
              setSettingsSection(row ? { section, row } : section)
            }
            onSwitchTheme={(nextTheme) => setTheme(nextTheme ?? resolveNextExodusTheme(theme))}
            onSelectConversation={() => defaultSpaceStore.activateView("activity", null)}
          />
        )}
        settingsOpen={settingsSection !== null}
        renderSettingsOverlay={() => (
          <ConnectedSettingsOverlay
            environmentId={environmentId}
            spaceStore={defaultSpaceStore}
            activeSection={settingsSection ?? DEFAULT_SETTINGS_SECTION}
            rowNavigation={
              typeof settingsRoute === "object" ? (settingsRoute ?? undefined) : undefined
            }
            onSelectSection={setSettingsSection}
            onClose={() => setSettingsSection(null)}
            automationsSlot={
              <Suspense fallback={workspaceLoading}>
                <LazyGlobalAutomations
                  domainState={domainState}
                  observationState={observationState}
                />
              </Suspense>
            }
          />
        )}
      >
        {showOnboarding ? (
          <ConnectedOnboardingFlow
            key={currentEnvironmentKey}
            environmentId={environmentId}
            showWordmark={false}
            onOpenProviderSettings={() => setSettingsSection("models")}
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
      {showOnboarding ? null : <FloatingComposerOverlay environmentId={environmentId} />}
      <WorkspaceCreationDialogs open={creationDialog} onOpenChange={setCreationDialog} />
      <WorkspaceSecondaryModals
        environmentId={environmentId}
        domainState={domainState}
        observationState={observationState}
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
  const search = typeof window === "undefined" ? "" : window.location.search;
  const mode = readDesktopWindowMode(search);
  if (mode.kind === "popout" || mode.kind === "quick-composer") {
    return <DesktopWindowShell mode={mode} />;
  }
  return <ExodusWorkspaceSession spaceId={mode.kind === "space" ? mode.spaceId : null} />;
}
