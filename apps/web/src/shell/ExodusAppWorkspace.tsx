import {
  selectActiveBots,
  selectAllBots,
  selectIsOnboardingRequired,
  selectMainBot,
} from "@exodus/client-runtime/bot";
import { selectMainConversationForBot, selectRoomById } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { pendingAttentionItems } from "@exodus/client-runtime/work";
import { BotBatchCreateResultCard } from "@exodus/contracts/bot";
import { WorkItemId, type BotId, type RoomId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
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
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { ConnectedBotConfigModal } from "~/domains/relations/bot-config/ConnectedBotConfigModal";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import { ConnectedBotBatchCreateCard } from "~/domains/relations/onboarding/BotBatchCreateCard";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import { registerAutomationReportL1Card } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { ConnectedAutomationEditorModal } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import { ConnectedInboxHost } from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { useTheme } from "~/appearance/useTheme";
import { m } from "~/i18n/messages";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import { defaultSpaceStore } from "~/space/spaceStore";
import { useProjects } from "~/state/entities";
import { readPrimaryEnvironmentId, usePrimaryEnvironmentId } from "~/state/environments";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/state/exodus";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { IdentificationCard } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { PopoverCreateHandle, PopoverTrigger } from "~/ui/overlays/popover";

import { ExodusShell } from "./ExodusShell";
import { WorkbenchToggle } from "./ShellTopBar";
import { WorkspaceBotAutomations } from "./workspace/WorkspaceBotAutomations";
import { WorkspaceBotCompanion } from "./workspace/WorkspaceBotCompanion";
import {
  WorkspaceContactActions,
  WorkspaceCreationDialogs,
  type WorkspaceCreationKind,
} from "./workspace/WorkspaceCreationDialogs";
import { ConnectedExodusCommandPalette } from "./command-palette/ConnectedExodusCommandPalette";
import { useCommandPaletteShortcut } from "./command-palette/ExodusCommandPalette";
import { resolveNextExodusTheme } from "./command-palette/commandPaletteEntries";
import {
  captureWorkspaceFocus,
  focusWorkspaceConversation,
  openWorkspaceInboxTarget,
  useWorkspaceViewOptions,
  useWorkspaceSettingsShortcut,
} from "./workspace/useExodusWorkspaceActions";
import {
  openWorkspaceResource,
  resolveRoomPreviewThread,
  resolveWorkspaceProjectId,
  toggleWorkspaceResources,
} from "./workspace/workspaceViewPool";

const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "profile";
const isBotBatchCreateResultCard = Schema.is(BotBatchCreateResultCard);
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
      validate: isBotBatchCreateResultCard,
      render: ({ card }) => <ConnectedBotBatchCreateCard card={card} />,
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

export function ExodusAppWorkspace() {
  registerDefaultExodusWorkspaceResources();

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
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const { theme, setTheme } = useTheme();
  const projects = useProjects();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId | null>(null);
  const [rightDockSlot, setRightDockSlot] = useState<RightDockSlot>(null);
  const [rightDockHandle] = useState(PopoverCreateHandle);
  const [onboardingDismissedEnvKey, setOnboardingDismissedEnvKey] = useState<string | null>(null);
  const [botConfigModal, setBotConfigModal] = useState<{
    botId: BotId;
    initialSection: NonNullable<BotConfigModalProps["initialSection"]>;
  } | null>(null);
  const [creationDialog, setCreationDialog] = useState<WorkspaceCreationKind | null>(null);
  const [automationModalBotId, setAutomationModalBotId] = useState<BotId | null>(null);
  const companionAnchor = useRef<HTMLButtonElement>(null);
  const autoSelectedEnvKeyRef = useRef<string | null>(null);

  useCommandPaletteShortcut({
    open: commandPaletteOpen,
    onOpenChange: setCommandPaletteOpen,
  });
  useWorkspaceSettingsShortcut(() => {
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
      setRightDockSlot(null);
      focusWorkspaceConversation(conversationId);
    },
  });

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
  const { viewPool, addableViews, optionalViews, extraCommands, onExecuteCustomCommand } =
    useWorkspaceViewOptions({
      environmentId,
      projectId,
      space,
      threadId:
        activeConversation?.kind === "room"
          ? resolveRoomPreviewThread(domainState, activeConversation.roomId)
          : originBinding?.status === "valid"
            ? originBinding.threadId
            : null,
      onOpenResource: openResource,
    });
  const openBotConfig = (
    botId: BotId,
    initialSection: NonNullable<BotConfigModalProps["initialSection"]> = "general",
  ) => {
    setBotConfigModal({ botId, initialSection });
    setRightDockSlot(null);
  };
  const openPersona = (botId: BotId) => openBotConfig(botId, "persona");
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
            setAutomationModalBotId(botId);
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

  const currentEnvironmentKey = environmentId ?? "__none__";
  const showOnboarding =
    domainProjection.status === "ready" &&
    selectIsOnboardingRequired(domainProjection.state) &&
    onboardingDismissedEnvKey !== currentEnvironmentKey;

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
        onOpenBotCompanion: (botId) => {
          if (selectBot(botId)) setRightDockSlot("companion");
        },
        onOpenRoomCompanion: openRoomCompanion,
        onOpenRoomConfig: openRoomCompanion,
      }}
    >
      <ExodusShell
        theme={theme}
        activeConversationId={activeConversationId}
        pendingCount={pendingCount}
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
            dock={{ anchor: companionAnchor, handle: rightDockHandle }}
            renderAnchor={(inboxAnchor) => (
              <>
                {inboxAnchor}
                {companionContent !== null ? (
                  <PopoverTrigger
                    handle={rightDockHandle}
                    ref={companionAnchor}
                    type="button"
                    data-ex-topbar-btn=""
                    aria-label={m(msg("Companion Card"))}
                    aria-pressed={rightDockSlot === "companion"}
                    onClick={() =>
                      setRightDockSlot(rightDockSlot === "companion" ? null : "companion")
                    }
                  >
                    <IdentificationCard size={16} aria-hidden="true" />
                  </PopoverTrigger>
                ) : null}
                <WorkbenchToggle
                  open={!effectiveLayout.resources.collapsed}
                  onToggle={() => toggleWorkspaceResources(defaultSpaceStore, viewPool)}
                />
              </>
            )}
          />
        }
        commandPaletteOpen={commandPaletteOpen}
        onCommandPaletteOpenChange={setCommandPaletteOpen}
        renderCommandPalette={() => (
          <ConnectedExodusCommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            environmentId={environmentId}
            spaceStore={defaultSpaceStore}
            interactionStore={defaultInteractionTargetStore}
            currentTheme={theme}
            shortcutEnabled={false}
            optionalViews={optionalViews}
            extraCommands={extraCommands}
            onExecuteCustomCommand={onExecuteCustomCommand}
            onCreateBot={() => setCreationDialog("bot")}
            onCreateRoom={() => setCreationDialog("room")}
            onOpenView={(resource) => openResource(resource)}
            onFocusOpenResource={() => setSettingsSection(null)}
            onOpenSettings={(section) => setSettingsSection(section ?? DEFAULT_SETTINGS_SECTION)}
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
            onRefreshProviders={() => {
              if (environmentId !== null) void refreshProviders({ environmentId, input: {} });
            }}
            onCompleted={(_botId, conversationId) => {
              if (readPrimaryEnvironmentId() !== environmentId) return;
              setOnboardingDismissedEnvKey(currentEnvironmentKey);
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
      <ConnectedBotConfigModal
        open={botConfigModal !== null}
        onOpenChange={(open) => {
          if (!open) setBotConfigModal(null);
        }}
        environmentId={environmentId}
        botId={botConfigModal?.botId ?? null}
        initialSection={botConfigModal?.initialSection}
        automationsSlot={
          botConfigModal && (
            <WorkspaceBotAutomations
              botId={botConfigModal.botId}
              environmentId={environmentId}
              onNavigate={() => setBotConfigModal(null)}
            />
          )
        }
      />
      {automationModalBotId !== null ? (
        <ConnectedAutomationEditorModal
          open
          onOpenChange={(open) => {
            if (!open) setAutomationModalBotId(null);
          }}
          defaultKind="rule"
          defaultResponsibleBotId={automationModalBotId}
          domainState={domainState}
          observationState={observationState}
        />
      ) : null}
    </WorkspaceContactActions>
  );
}
