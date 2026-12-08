import { useGT } from "gt-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from "react";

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
  const menuRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- positions the measured popup within the viewport and moves keyboard focus into it
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - bounds.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - bounds.height - 4))}px`;
    menu.querySelector("button")?.focus();
  }, [x, y]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- closes the menu for pointer interaction outside its surface
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const menu = menuRef.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) {
        onClose(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, [onClose]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % items.length
        : event.key === "ArrowUp"
          ? (index - 1 + items.length) % items.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  if (actions.length === 0) return null;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={gt("Tab layout actions")}
      data-dock="context-menu"
      data-ex-glass="dropdown"
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          onClose(false);
        }
      }}
    >
      {actions.map((action) => (
        <button
          key={action.key}
          type="button"
          role="menuitem"
          data-dock="context-menu-item"
          tabIndex={-1}
          onClick={() => {
            onClose(true);
            onSelect(action.command);
          }}
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
