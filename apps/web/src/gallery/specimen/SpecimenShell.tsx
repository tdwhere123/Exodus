import { useRef, useState, type ReactNode } from "react";
import { ShellTopBar } from "~/shell/ShellTopBar";
import { DesktopWindowControls } from "~/shell/DesktopWindowControls";
import { ShellBottomCluster } from "~/shell/ShellBottomCluster";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { SpecimenDock } from "./conversation/SpecimenDock";
import { DirectoryDialogs } from "./conversation/DirectoryDialogs";
import { IdentificationCard, SidebarSimple, UsersThree } from "~/ui/icons";
import { pick } from "./i18n/localizedCopy";
import { COPY, type SpecimenContext } from "./specimenData";
import "~/shell/shell.css";
import "~/space/space.css";

export function SpecimenShell({
  context,
  children,
}: {
  context: SpecimenContext;
  children: ReactNode;
}) {
  const activity = useRef<HTMLElement>(null),
    inboxAnchorRef = useRef<HTMLButtonElement>(null);
  const [maximized, setMaximized] = useState(false);
  const { companionAnchorRef } = context;
  const d = context.directory,
    collapsed = !context.spaceSnapshot.effectiveLayout.navigation.expanded;
  const isSettings = context.scene === "settings";
  const inConversation = ["study-chat", "precision-workbench", "companion-card"].includes(
    context.scene,
  );
  const resources = context.spaceSnapshot.effectiveLayout.resources;
  const workbenchOpen =
    !!context.conversationProject && !context.activity.worker && !resources.collapsed;
  const isRoom = Boolean(d.room);
  const CompanionIcon = isRoom ? UsersThree : IdentificationCard;
  return (
    <div data-sp="shell" data-maximized={maximized || undefined}>
      <ShellTopBar
        store={context.spaceStore}
        snapshot={context.spaceSnapshot}
        pendingCount={context.pendingCount}
        overlayMode={isSettings}
        trailingSlot={
          <>
            <InboxAnchor
              ref={inboxAnchorRef}
              open={context.slot === "inbox"}
              onToggle={context.toggleInbox}
              pendingCount={context.pendingCount}
              runningCount={context.fixtures.runningTasks.length}
            />
            {inConversation && (
              <button
                type="button"
                data-ex-topbar-btn=""
                ref={companionAnchorRef}
                aria-label={pick(
                  isRoom ? { zh: "聊天室伴侣小卡", en: "Room companion card" } : COPY.companionCard,
                  context.locale,
                )}
                aria-pressed={context.slot === "companion"}
                onClick={() => context.setSlot(context.slot === "companion" ? null : "companion")}
              >
                <CompanionIcon size={17} aria-hidden />
              </button>
            )}
            {inConversation && context.conversationProject && (
              <button
                type="button"
                data-ex-topbar-btn=""
                data-testid="specimen-workbench-toggle"
                aria-label={pick(
                  workbenchOpen ? COPY.closeWorkbench : COPY.openWorkbench,
                  context.locale,
                )}
                aria-pressed={workbenchOpen}
                onClick={() => {
                  context.activity.setWorker(null);
                  context.spaceStore.setResourcesCollapsed(workbenchOpen);
                }}
              >
                <SidebarSimple mirrored size={17} aria-hidden />
              </button>
            )}
          </>
        }
        windowControlsSlot={
          <DesktopWindowControls
            maximized={maximized}
            onToggleMaximize={() => setMaximized(!maximized)}
            onMinimize={() => {}}
            onClose={() => {}}
          />
        }
      />
      <div data-sp="shell-body">
        {!isSettings && (
          <aside data-sp="rail" data-collapsed={collapsed || undefined}>
            <ContactsRail
              bots={d.bots}
              rooms={d.rooms}
              mainBotId="mira"
              selected={{ id: d.activeId, kind: d.room ? "room" : "bot" }}
              collapsed={collapsed}
              onSelectBot={context.selectConversation}
              onSelectRoom={context.selectConversation}
              onOpenConfig={(id) => d.configure(id)}
              onCreateBot={() => d.setModal({ kind: "bot" })}
              onCreateRoom={() => d.setModal({ kind: "room" })}
              onOpenRoomConfig={(id) => d.setModal({ kind: "room-config", id })}
            />
            <ShellBottomCluster
              expanded={!collapsed}
              onOpenSettings={() => context.onOpenSettingsSection("profile")}
            />
          </aside>
        )}
        <main
          ref={activity}
          data-sp="activity"
          data-fullscreen={isSettings ? "" : undefined}
          data-card-open={context.slot || undefined}
        >
          {children}
          {!isSettings && (
            <SpecimenDock context={context} container={activity} inboxAnchorRef={inboxAnchorRef} />
          )}
        </main>
      </div>
      <DirectoryDialogs context={context} />
    </div>
  );
}
