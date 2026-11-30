import { selectIsOnboardingRequired } from "@exodus/client-runtime/bot";
import { selectMainConversationForBot } from "@exodus/client-runtime/conversation";
import { pendingAttentionItems } from "@exodus/client-runtime/work";
import { BotBatchCreateResultCard } from "@exodus/contracts/bot";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import * as Schema from "effect/Schema";
import { useState } from "react";

import { createForkAnchorL1Registration } from "~/domains/conversation/fork/connected/ConnectedForkAnchorCard";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import {
  type RichContentRegistry,
  defaultRichContentRegistry,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";
import { ConnectedRoomCompanionCard } from "~/domains/conversation/room/connected/ConnectedRoomCompanionCard";
import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { useActiveInteractionTarget } from "~/domains/interaction/target/useInteractionTarget";
import { BotCompanionView } from "~/domains/relations/companion/BotCompanionView";
import { ConnectedBotBatchCreateCard } from "~/domains/relations/onboarding/BotBatchCreateCard";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { SettingsSectionId } from "~/domains/settings/settingsTypes";
import { registerAutomationReportL1Card } from "~/domains/work/automation/connected/AutomationReportCardL1";
import { ConnectedGlobalAutomations } from "~/domains/work/automation/connected/AutomationResourceView";
import { ConnectedInboxHost } from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { useTheme } from "~/hooks/useTheme";
import { registerExodusViewManifests } from "~/space/exodusViewManifests";
import { defaultSpaceStore } from "~/space/spaceStore";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusDomainProjection, useExodusObservationProjection } from "~/state/exodus";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

import { ExodusShell } from "./ExodusShell";
import { ConnectedExodusCommandPalette } from "./command-palette/ConnectedExodusCommandPalette";
import { useCommandPaletteShortcut } from "./command-palette/ExodusCommandPalette";
import { resolveNextExodusTheme } from "./command-palette/commandPaletteEntries";

const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "profile";
const isBotBatchCreateResultCard = Schema.is(BotBatchCreateResultCard);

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

function openInboxTargetResource(resource: ResourceRef): boolean {
  if (resource.kind === "conversation") {
    defaultInteractionTargetStore.setExplicitTarget(
      { conversationId: resource.conversationId },
      "user-select",
    );
    return true;
  }
  if (resource.kind === "activity-feed") {
    return defaultSpaceStore.addViewToResources(resource);
  }
  return defaultSpaceStore.openResourceInTemporaryLayer(resource);
}

export function ExodusAppWorkspace() {
  registerDefaultExodusWorkspaceResources();

  const environmentId = usePrimaryEnvironmentId();
  const domainProjection = useExodusDomainProjection(environmentId);
  const observationProjection = useExodusObservationProjection(environmentId);
  const activeTarget = useActiveInteractionTarget();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const { theme, setTheme } = useTheme();
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] =
    useState<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [rightDockSlot, setRightDockSlot] = useState<RightDockSlot>(null);
  const [onboardingDismissedEnvKey, setOnboardingDismissedEnvKey] = useState<string | null>(null);

  useCommandPaletteShortcut({
    open: commandPaletteOpen,
    onOpenChange: setCommandPaletteOpen,
  });

  const activeConversationId = activeTarget?.conversationId ?? null;
  const activeConversation =
    activeConversationId === null
      ? null
      : (domainProjection.state.conversations[activeConversationId] ?? null);

  let companionContent = null;
  if (activeConversation?.kind === "room") {
    companionContent = (
      <ConnectedRoomCompanionCard
        roomId={activeConversation.roomId}
        environmentId={environmentId}
      />
    );
  } else if (activeConversation?.kind === "main" || activeConversation?.kind === "fork") {
    companionContent = (
      <BotCompanionView
        botId={activeConversation.botId}
        environmentId={environmentId}
        onSelectModel={() => {
          setSettingsSection("models");
          setSettingsOpen(true);
        }}
      />
    );
  }

  const pendingCount = pendingAttentionItems({
    domainState: domainProjection.state,
    observationState: observationProjection.state,
  }).length;

  const currentEnvironmentKey = environmentId ?? "__none__";
  const showOnboarding =
    domainProjection.status === "ready" &&
    selectIsOnboardingRequired(domainProjection.state) &&
    onboardingDismissedEnvKey !== currentEnvironmentKey;

  return (
    <ExodusShell
      theme={theme}
      activeConversationId={activeConversationId}
      pendingCount={pendingCount}
      onOpenPending={() => {
        setRightDockSlot((current) => (current === "inbox" ? null : "inbox"));
      }}
      onOpenSettings={() => {
        setSettingsSection(DEFAULT_SETTINGS_SECTION);
        setSettingsOpen(true);
      }}
      topBarTrailingSlot={
        <ConnectedInboxHost
          activeSlot={rightDockSlot}
          onActiveSlotChange={setRightDockSlot}
          companionContent={companionContent}
          environmentId={environmentId}
          onOpenResource={openInboxTargetResource}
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
          onOpenSettings={(section) => {
            setSettingsSection(section ?? DEFAULT_SETTINGS_SECTION);
            setSettingsOpen(true);
          }}
          onSwitchTheme={(nextTheme) => {
            setTheme(nextTheme ?? resolveNextExodusTheme(theme));
          }}
          onSelectConversation={(conversationId) => {
            defaultInteractionTargetStore.setExplicitTarget({ conversationId }, "command");
          }}
        />
      )}
      settingsOpen={settingsOpen}
      onSettingsOpenChange={setSettingsOpen}
      renderSettingsOverlay={() => (
        <ConnectedSettingsOverlay
          environmentId={environmentId}
          spaceStore={defaultSpaceStore}
          activeSection={settingsSection}
          onSelectSection={setSettingsSection}
          onClose={() => {
            setSettingsOpen(false);
          }}
          automationsSlot={
            <ConnectedGlobalAutomations
              domainState={domainProjection.state}
              observationState={observationProjection.state}
            />
          }
        />
      )}
    >
      {showOnboarding ? (
        <ConnectedOnboardingFlow
          environmentId={environmentId}
          onOpenProviderSettings={() => {
            setSettingsSection("models");
            setSettingsOpen(true);
          }}
          onRefreshProviders={() => {
            if (environmentId !== null) {
              void refreshProviders({ environmentId, input: {} });
            }
          }}
          onCompleted={(botId) => {
            setOnboardingDismissedEnvKey(currentEnvironmentKey);
            const mainConversation = selectMainConversationForBot(domainProjection.state, botId);
            if (mainConversation !== null) {
              defaultInteractionTargetStore.setExplicitTarget(
                { conversationId: mainConversation.conversationId },
                "user-select",
              );
            }
          }}
        />
      ) : undefined}
    </ExodusShell>
  );
}
