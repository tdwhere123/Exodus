import { useGT } from "gt-react";
import { Menu, MenuButton, MenuPopup } from "~/ui/overlays/menu";
import { desktopShell } from "~/platform/desktopShell";
import { toastManager } from "~/ui/layout/toast";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";

import type { DockCommand, DockMoveAction } from "./dockCommands";

export interface DockContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly actions: readonly DockMoveAction[];
  readonly resource?: ResourceRef | undefined;
  readonly onSelect: (command: DockCommand) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function DockContextMenu({
  x,
  y,
  actions,
  resource,
  onSelect,
  onClose,
}: DockContextMenuProps) {
  const gt = useGT();
  const shell = desktopShell();
  if (!actions.length && !(shell && resource)) return null;
  return (
    <Menu
      defaultOpen
      modal={false}
      onOpenChange={(open, details) => {
        if (!open) onClose(details.reason === "escape-key" || details.reason === "item-press");
      }}
    >
      <MenuPopup
        anchor={{ getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }}
        align="start"
        sideOffset={0}
        width="content"
        padding="none"
        finalFocus={false}
        aria-label={gt("Tab layout actions")}
        data-dock="context-menu"
      >
        {shell && resource && (
          <MenuButton
            data-dock="context-menu-item"
            disabled={resource.kind === "device"}
            onClick={async () => {
              const accepted = await shell
                .command({ action: "open-popout", resource: JSON.stringify(resource) })
                .catch(() => false);
              if (!accepted)
                toastManager.add({
                  type: "error",
                  title: gt("Could not open this resource in a new window."),
                });
            }}
          >
            {resource.kind === "device"
              ? gt("Devices stay in the workspace")
              : gt("Open in new window")}
          </MenuButton>
        )}
        {actions.map((action) => (
          <MenuButton
            key={action.key}
            data-dock="context-menu-item"
            onClick={() => onSelect(action.command)}
          >
            {action.label}
          </MenuButton>
        ))}
      </MenuPopup>
    </Menu>
  );
}
