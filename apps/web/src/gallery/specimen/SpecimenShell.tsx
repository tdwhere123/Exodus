import { useRef, useState, type ReactNode } from "react";
import { ShellTopBar } from "~/shell/ShellTopBar";
import { DesktopWindowControls } from "~/shell/DesktopWindowControls";
import { ShellBottomCluster } from "~/shell/ShellBottomCluster";
import { InboxAnchor } from "~/domains/work/inbox/InboxAnchor";
import { ContactsRail } from "~/domains/relations/contacts/ContactsRail";
import { SpecimenDock } from "./conversation/SpecimenDock";
import { DirectoryDialogs } from "./conversation/DirectoryDialogs";
import type { SpecimenContext } from "./specimenData";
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
  const d = context.directory,
    collapsed = !context.spaceSnapshot.effectiveLayout.navigation.expanded;
  function openCompanion(id: string) {
    context.selectConversation(id);
    context.setSlot("companion");
  }
  return (
    <div data-sp="shell" data-maximized={maximized || undefined}>
      <ShellTopBar
        store={context.spaceStore}
        snapshot={context.spaceSnapshot}
        pendingCount={context.pendingCount}
        wordmarkVariant={context.wordmarkVariant}
        trailingSlot={
          <InboxAnchor
            ref={inboxAnchorRef}
            open={context.slot === "inbox"}
            onToggle={context.toggleInbox}
            pendingCount={context.pendingCount}
            runningCount={context.fixtures.runningTasks.length}
          />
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
            onOpenCompanion={openCompanion}
            onOpenRoomCompanion={openCompanion}
            onOpenRoomConfig={(id) => d.setModal({ kind: "room-config", id })}
          />
          <ShellBottomCluster
            expanded={!collapsed}
            onOpenSettings={() => context.onOpenSettingsSection("profile")}
          />
        </aside>
        <main ref={activity} data-sp="activity" data-card-open={context.slot || undefined}>
          {children}
          <SpecimenDock context={context} container={activity} inboxAnchorRef={inboxAnchorRef} />
        </main>
      </div>
      <DirectoryDialogs context={context} />
    </div>
  );
}
