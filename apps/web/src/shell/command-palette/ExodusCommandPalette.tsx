import type { ResourceRefKind } from "@exodus/contracts/protocol/resource-ref";
import { isMacPlatform } from "@exodus/shared/keybindings";
import { T, useGT, useMessages } from "gt-react";
import { createElement, useEffect, useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { SETTINGS_SECTION_ICONS } from "~/domains/settings/settingsTypes";
import { describeResourceKind } from "~/space/viewRegistry";
import { cn } from "~/ui/cn";
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Gear,
  House,
  type Icon,
  Layout,
  Lightning,
  MagnifyingGlass,
  Palette,
  Plus,
  Robot,
  UsersThree,
} from "~/ui/icons";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandShortcut,
} from "~/ui/overlays/command";
import { Badge } from "~/ui/primitives/badge";
import { Kbd, KbdGroup } from "~/ui/primitives/kbd";
import {
  executeCommandPaletteEntry,
  isCommandPaletteToggleShortcut,
  searchCommandPalette,
} from "./commandPaletteSearch";
import type {
  CommandPaletteDataSource,
  CommandPaletteEntry,
  CommandPaletteGroupId,
  CommandPaletteIconKind,
  ExodusCommandPaletteProps,
} from "./commandPaletteTypes";
import "./command-palette.css";

export interface UseCommandPaletteShortcutOptions {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly enabled?: boolean | undefined;
}

export function useCommandPaletteShortcut({
  open,
  onOpenChange,
  onToggle,
  enabled = true,
}: UseCommandPaletteShortcutOptions): void {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- registers and cleans up the global window keydown listener while mounted
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isCommandPaletteToggleShortcut(event)) return;
      event.preventDefault();
      if (onToggle) {
        onToggle();
        return;
      }
      if (onOpenChange) {
        onOpenChange(!(open ?? false));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [enabled, onOpenChange, onToggle, open]);
}

function resolveGroupLabel(groupId: CommandPaletteGroupId, gt: ReturnType<typeof useGT>): string {
  switch (groupId) {
    case "bots":
      return gt("Bots");
    case "rooms":
      return gt("Rooms");
    case "spaces":
      return gt("Spaces");
    case "open-resources":
      return gt("Open resources");
    case "automations":
      return gt("Automations & subscriptions");
    case "settings":
      return gt("Settings");
    case "commands":
      return gt("Commands");
  }
}

const ENTRY_ICONS: Readonly<
  Record<Exclude<CommandPaletteIconKind, ResourceRefKind> | "automation", Icon>
> = {
  bot: Robot,
  room: UsersThree,
  "default-space": House,
  space: Layout,
  automation: Lightning,
  subscription: Bell,
  settings: Gear,
  ...SETTINGS_SECTION_ICONS,
  "switch-theme": Palette,
  "new-space": Plus,
  view: Layout,
};

function renderEntryIcon(entry: CommandPaletteEntry) {
  if (entry.action.kind === "select-bot") {
    return <NeighborAvatar avatar={entry.avatar ?? null} name={entry.title} size={22} decorative />;
  }
  const iconComponent = entry.resourceKind
    ? describeResourceKind(entry.resourceKind).icon
    : entry.iconKind && entry.iconKind in ENTRY_ICONS
      ? ENTRY_ICONS[
          entry.iconKind as Exclude<CommandPaletteIconKind, ResourceRefKind> | "automation"
        ]
      : entry.iconKind
        ? describeResourceKind(entry.iconKind as ResourceRefKind).icon
        : Layout;
  return createElement(iconComponent, {
    size: 15,
    weight: "regular",
  });
}

function CommandPaletteEntryRow({
  entry,
  onSelect,
}: {
  readonly entry: CommandPaletteEntry;
  readonly onSelect: (entry: CommandPaletteEntry) => void;
}) {
  return (
    <CommandItem
      value={entry.id}
      disabled={entry.disabled}
      data-slot="command-palette-item"
      data-entry-group={entry.group}
      data-current={entry.current ? "true" : undefined}
      onClick={() => onSelect(entry)}
    >
      <span data-slot="command-palette-item-icon" aria-hidden="true">
        {renderEntryIcon(entry)}
      </span>
      <span data-slot="command-palette-item-body">
        <span data-slot="command-palette-item-title" dir="auto">
          {entry.title}
        </span>
        {entry.subtitle ? (
          <span data-slot="command-palette-item-subtitle" dir="auto">
            {entry.subtitle}
          </span>
        ) : null}
      </span>
      {entry.badge || entry.shortcut ? (
        <span data-slot="command-palette-item-trailing">
          {entry.badge ? (
            <Badge size="sm" variant={entry.badgeTone ?? "secondary"}>
              {entry.badge}
            </Badge>
          ) : null}
          {entry.shortcut && entry.shortcut.length > 0 ? (
            <CommandShortcut>
              <KbdGroup>
                {entry.shortcut.map((keycap) => (
                  <Kbd key={`${entry.id}-kbd-${keycap}`}>{keycap}</Kbd>
                ))}
              </KbdGroup>
            </CommandShortcut>
          ) : null}
        </span>
      ) : null}
    </CommandItem>
  );
}

export function ExodusCommandPaletteBody({
  dataSource,
  query,
  onQueryChange,
  onSelectEntry,
  activeSpaceName,
}: {
  readonly dataSource: CommandPaletteDataSource;
  readonly query: string;
  readonly onQueryChange: (next: string) => void;
  readonly onSelectEntry: (entry: CommandPaletteEntry) => void;
  readonly activeSpaceName?: string | undefined;
}) {
  const gt = useGT();
  const translate = useMessages();
  const primaryModifierKey = isMacPlatform(
    typeof navigator !== "undefined" ? navigator.platform : "",
  )
    ? "⌘"
    : "Ctrl";
  const searchResult = searchCommandPalette(dataSource, query, { translate });
  const autocompleteItems = searchResult.entries.map((entry) => entry.id);

  return (
    <div data-slot="command-palette-shell">
      <Command
        mode="none"
        items={autocompleteItems}
        value={query}
        onValueChange={(nextQuery) => onQueryChange(nextQuery)}
      >
        <CommandInput
          aria-label={gt("Search bots, rooms, spaces, automations, or commands")}
          placeholder={gt("Search bots, rooms, spaces, automations, or commands...")}
        />
        <CommandPanel data-slot="command-panel">
          <CommandList>
            <CommandEmpty data-slot="command-palette-empty">
              <MagnifyingGlass size={20} weight="light" aria-hidden="true" />
              <span>
                <T>No matching bots, rooms, spaces, or commands.</T>
              </span>
            </CommandEmpty>
            {searchResult.groups.map((group) => (
              <CommandGroup key={group.id} data-group-id={group.id}>
                <CommandGroupLabel>{resolveGroupLabel(group.id, gt)}</CommandGroupLabel>
                {group.entries.map((entry) => (
                  <CommandPaletteEntryRow key={entry.id} entry={entry} onSelect={onSelectEntry} />
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </CommandPanel>
        <CommandFooter data-slot="command-palette-footer">
          <div data-slot="command-palette-footer-hints">
            <KbdGroup>
              <Kbd>
                <ArrowUp size={11} aria-hidden="true" />
              </Kbd>
              <Kbd>
                <ArrowDown size={11} aria-hidden="true" />
              </Kbd>
              <span>
                <T>Navigate</T>
              </span>
            </KbdGroup>
            <KbdGroup>
              <Kbd>Enter</Kbd>
              <span>
                <T>Select</T>
              </span>
            </KbdGroup>
            <KbdGroup>
              <Kbd>Esc</Kbd>
              <span>
                <T>Close</T>
              </span>
            </KbdGroup>
          </div>
          {activeSpaceName ? (
            <span data-slot="command-palette-footer-space">{activeSpaceName}</span>
          ) : (
            <KbdGroup>
              <Kbd>{primaryModifierKey}</Kbd>
              <Kbd>K</Kbd>
            </KbdGroup>
          )}
        </CommandFooter>
      </Command>
    </div>
  );
}

export function ExodusCommandPalette({
  open,
  onOpenChange,
  dataSource,
  shortcutEnabled = true,
  activeSpaceName,
  className,
  ...handlers
}: ExodusCommandPaletteProps) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    setQuery("");
  }

  useCommandPaletteShortcut({
    open,
    onOpenChange,
    enabled: shortcutEnabled,
  });

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setQuery("");
    }
    onOpenChange(nextOpen);
  };

  const handleSelectEntry = (entry: CommandPaletteEntry) => {
    executeCommandPaletteEntry(entry, handlers, () => {
      handleOpenChange(false);
    });
  };

  return (
    <CommandDialog open={open} onOpenChange={handleOpenChange}>
      <CommandDialogPopup
        aria-label={gt("Command palette")}
        className={cn(className)}
        data-ex-command-palette-popup=""
        data-testid="exodus-command-palette"
        onBackdropPointerDown={() => handleOpenChange(false)}
      >
        <ExodusCommandPaletteBody
          dataSource={{
            ...dataSource,
            canOpenExtensions:
              !!handlers.onOpenCapabilities && dataSource.canOpenExtensions !== false,
          }}
          query={query}
          onQueryChange={setQuery}
          onSelectEntry={handleSelectEntry}
          activeSpaceName={activeSpaceName}
        />
      </CommandDialogPopup>
    </CommandDialog>
  );
}
