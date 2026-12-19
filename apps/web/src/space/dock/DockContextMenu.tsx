import { useGT } from "gt-react";
import { Menu, MenuButton, MenuPopup } from "~/ui/overlays/menu";

import type { DockCommand, DockMoveAction } from "./dockCommands";

export interface DockContextMenuProps {
  readonly x: number;
  readonly y: number;
  readonly actions: readonly DockMoveAction[];
  readonly onSelect: (command: DockCommand) => void;
  readonly onClose: (restoreFocus: boolean) => void;
}

export function DockContextMenu({ x, y, actions, onSelect, onClose }: DockContextMenuProps) {
  const gt = useGT();
  if (!actions.length) return null;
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
