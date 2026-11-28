import { useGT } from "gt-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { CaretDown, Check, type Icon, Plus } from "~/ui/icons";
import type { ConnectedAddableView, ConnectedPanelTab } from "./connectedTabGeometry";

interface TabMenuEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: Icon;
  readonly checked?: boolean;
  readonly onSelect: () => void;
}

function MenuItems({
  label,
  entries,
  onDismiss,
}: {
  readonly label: string;
  readonly entries: readonly TabMenuEntry[];
  readonly onDismiss: (restoreFocus: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- gives keyboard users immediate control of the opened menu
  useEffect(() => {
    const menu = ref.current;
    const first = menu?.querySelector<HTMLElement>('[aria-checked="true"], [role="menuitem"]');
    (first ?? menu?.querySelector<HTMLElement>("button"))?.focus();
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onDismiss(true);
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

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      data-connected="dropdown"
      data-ex-glass="dropdown"
      onKeyDown={onKeyDown}
    >
      {entries.map(({ id, label, icon: EntryIcon, checked, onSelect }) => (
        <button
          key={id}
          type="button"
          role={checked === undefined ? "menuitem" : "menuitemradio"}
          aria-checked={checked}
          data-connected="dropdown-item"
          data-active={checked || undefined}
          tabIndex={-1}
          onClick={() => {
            onDismiss(checked === undefined);
            onSelect();
          }}
        >
          <EntryIcon size={14} weight="regular" aria-hidden="true" />
          <span data-connected="dropdown-label">{label}</span>
          {checked ? (
            <Check size={12} weight="regular" aria-hidden="true" data-connected="dropdown-check" />
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function ConnectedTabControls({
  overflowTabs,
  activeTabId,
  onActiveTabChange,
  addableViews,
}: {
  readonly overflowTabs: readonly ConnectedPanelTab[] | undefined;
  readonly activeTabId: string;
  readonly onActiveTabChange: (id: string) => void;
  readonly addableViews: readonly ConnectedAddableView[] | undefined;
}) {
  const gt = useGT();
  const [openMenu, setOpenMenu] = useState<"overflow" | "add" | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const allTabs = gt("All tabs");
  const addView = gt("Add view");
  const menus = [
    {
      id: "overflow",
      label: allTabs,
      icon: CaretDown,
      entries: overflowTabs?.map((tab) => ({
        id: tab.id,
        label: tab.title,
        icon: tab.icon,
        checked: tab.id === activeTabId,
        onSelect: () => onActiveTabChange(tab.id),
      })),
    },
    { id: "add", label: addView, icon: Plus, entries: addableViews },
  ] as const;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- dismisses the menu when a pointer leaves the control group
  useEffect(() => {
    if (openMenu === null) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !controls.current?.contains(event.target))
        setOpenMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    return () => window.removeEventListener("pointerdown", dismiss);
  }, [openMenu]);

  if (!overflowTabs?.length && !addableViews?.length) return null;
  return (
    <div
      ref={controls}
      data-connected="tabbar-controls"
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpenMenu(null);
        }
      }}
    >
      {menus.map(({ id, label, icon: MenuIcon, entries }) =>
        entries?.length ? (
          <div
            key={id}
            data-connected="menu-anchor"
            data-overflow-control={id === "overflow" || undefined}
          >
            <button
              type="button"
              data-connected="action"
              data-testid={`connected-tab-${id}`}
              aria-label={label}
              aria-haspopup="menu"
              aria-expanded={openMenu === id}
              onClick={() => setOpenMenu((current) => (current === id ? null : id))}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown") return;
                event.preventDefault();
                setOpenMenu(id);
              }}
            >
              <MenuIcon size={13} weight="regular" aria-hidden="true" />
            </button>
            {openMenu === id ? (
              <MenuItems
                label={label}
                entries={entries}
                onDismiss={(restoreFocus) => {
                  if (restoreFocus)
                    controls.current
                      ?.querySelector<HTMLElement>(`[data-testid="connected-tab-${id}"]`)
                      ?.focus();
                  setOpenMenu(null);
                }}
              />
            ) : null}
          </div>
        ) : null,
      )}
    </div>
  );
}
