import type { PopoverCreateHandle } from "~/ui/overlays/popover";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { WorkItemId, type BotId, type EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { useGT } from "gt-react";
import { Suspense, type ComponentProps, type ReactNode } from "react";

import { ConnectedRoomCompanionCard } from "~/domains/conversation/room/connected/ConnectedRoomCompanionCard";
import type { BotConfigModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import {
  ConnectedInboxHost,
  bindActivityDock,
  useActivityRightDock,
  type ConnectedInboxHostProps,
} from "~/domains/work/inbox/ConnectedInboxHost";
import type { RightDockSlot } from "~/domains/work/inbox/inboxTypes";
import { RightDockCardHost } from "~/domains/work/inbox/RightDockCardHost";
import { countResourceViews, type ResourcesSlotLayout } from "~/space/spaceLayout";
import { IdentificationCard } from "~/ui/icons";
import { WorkbenchToggle, WorkspaceFullscreenToggle } from "../ShellTopBar";
import { WorkspaceBotCompanion } from "./WorkspaceBotCompanion";

type CompanionProps = ComponentProps<typeof WorkspaceBotCompanion>;

export function renderWorkspaceCompanion({
  activeConversation,
  environmentId,
  projection,
  workspaceLoading,
  viewPool,
  openBotConfig,
  selectBot,
  setRightDockSlot,
  setSettingsSection,
  openResource,
  handleCreateFork,
  createAutomation,
  inspectAutomation,
}: {
  readonly activeConversation: DomainProjectionState["conversations"][string] | null | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly projection: CompanionProps["projection"];
  readonly workspaceLoading: ReactNode;
  readonly viewPool: ReadonlyArray<{
    readonly kind: ResourceRef["kind"];
    readonly resource: ResourceRef;
  }>;
  readonly openBotConfig: (
    botId: BotId,
    section?: NonNullable<BotConfigModalProps["initialSection"]>,
  ) => void;
  readonly selectBot: (botId: BotId) => boolean;
  readonly setRightDockSlot: (slot: RightDockSlot) => void;
  readonly setSettingsSection: (section: "projects") => void;
  readonly openResource: (resource: ResourceRef) => void;
  readonly handleCreateFork: () => void;
  readonly createAutomation: (botId: BotId) => void;
  readonly inspectAutomation: NonNullable<CompanionProps["onInspectAutomationRule"]>;
}) {
  const openWorker = (workerId: string) =>
    openResource({ kind: "background-work", filter: { workItemId: WorkItemId.make(workerId) } });

  const openPersona = (botId: BotId) => openBotConfig(botId, "persona");
  if (activeConversation?.kind === "room") {
    return (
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
    return (
      <Suspense fallback={workspaceLoading}>
        <WorkspaceBotCompanion
          modelInComposer={activeConversation.kind === "main"}
          key={JSON.stringify([environmentId, activeConversation.botId])}
          botId={activeConversation.botId}
          environmentId={environmentId}
          skillForkId={
            activeConversation.kind === "fork" ? activeConversation.conversationId : undefined
          }
          projection={projection}
          onManageBot={openBotConfig}
          onSelectProject={() => {
            const projectView = viewPool.find(({ kind }) => kind === "file" || kind === "git");
            if (projectView) openResource(projectView.resource);
            else {
              setSettingsSection("projects");
              setRightDockSlot(null);
            }
          }}
          onBindProject={(botId) => openBotConfig(botId, "access")}
          onOpenPersona={openPersona}
          onCreateFork={() => handleCreateFork()}
          onCreateAutomation={(botId) => {
            createAutomation(botId);
            setRightDockSlot(null);
          }}
          onInspectAutomationRule={(ruleId) => {
            inspectAutomation(ruleId);
            setRightDockSlot(null);
          }}
          onOpenInboxApproval={() => setRightDockSlot("inbox")}
          onOpenWorker={openWorker}
        />
      </Suspense>
    );
  }
  return null;
}

export function WorkspaceRightDock({
  focusIsland,
  inboxInNavigation,
  activeSlot: rightDockSlot,
  onActiveSlotChange: setRightDockSlot,
  companionContent,
  environmentId,
  onOpenResource,
  islandHandle,
  showOnboarding,
  conversationKind,
  hasProject,
  resources,
  toggleCompanion,
  onToggleWorkbench,
  fullscreenActive = false,
  onToggleFullscreen,
}: Pick<ConnectedInboxHostProps, "activeSlot" | "onActiveSlotChange" | "companionContent"> & {
  readonly focusIsland?: ReactNode;
  readonly inboxInNavigation: boolean;
  readonly islandHandle: ReturnType<typeof PopoverCreateHandle> | undefined;
  readonly environmentId: EnvironmentId | null;
  readonly onOpenResource: NonNullable<ConnectedInboxHostProps["onOpenResource"]>;
  readonly showOnboarding: boolean;
  readonly conversationKind: DomainProjectionState["conversations"][string]["kind"] | undefined;
  readonly hasProject: boolean;
  readonly resources: Pick<ResourcesSlotLayout, "root" | "collapsed">;
  readonly toggleCompanion: () => void;
  readonly onToggleWorkbench: () => void;
  readonly fullscreenActive?: boolean;
  readonly onToggleFullscreen?: (() => void) | undefined;
}) {
  const gt = useGT();
  const open =
    rightDockSlot === "inbox"
      ? !inboxInNavigation
      : rightDockSlot === "companion" && companionContent != null;
  const dock = bindActivityDock(useActivityRightDock(!focusIsland && open && !islandHandle));
  const hasOpenResources = countResourceViews(resources) > 0;
  const showWorkbenchToggle =
    conversationKind === "main" || conversationKind === "room" || hasProject || hasOpenResources;
  return (
    <>
      {showOnboarding || !onToggleFullscreen ? null : (
        <WorkspaceFullscreenToggle fullscreen={fullscreenActive} onToggle={onToggleFullscreen} />
      )}
      {focusIsland ??
        (inboxInNavigation ? (
          <RightDockCardHost
            {...(islandHandle
              ? {
                  mode: "popover" as const,
                  handle: islandHandle,
                  align: "center" as const,
                  alignOffset: 0,
                  popoverSideOffset: 6,
                  onOpenChange: (next: boolean) => setRightDockSlot(next ? "companion" : null),
                }
              : dock)}
            activeSlot={
              companionContent !== null && rightDockSlot === "companion" ? "companion" : null
            }
            onDismissDock={() => setRightDockSlot(null)}
            companionContent={companionContent}
            inboxContent={null}
          />
        ) : (
          <ConnectedInboxHost
            activeSlot={
              companionContent === null && rightDockSlot === "companion" ? null : rightDockSlot
            }
            onActiveSlotChange={setRightDockSlot}
            companionContent={companionContent}
            environmentId={environmentId}
            onOpenResource={onOpenResource}
            dock={dock}
          />
        ))}
      {!focusIsland && !inboxInNavigation && companionContent !== null ? (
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
        <WorkbenchToggle open={!resources.collapsed} onToggle={onToggleWorkbench} />
      ) : null}
    </>
  );
}
