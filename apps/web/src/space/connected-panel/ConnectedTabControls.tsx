import { useGT } from "gt-react";
import { useRef } from "react";

import { CaretDown, Check, Plus } from "~/ui/icons";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "~/ui/overlays/menu";
import type { ConnectedAddableView, ConnectedPanelTab } from "./connectedTabGeometry";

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
  const controlsRef = useRef<HTMLDivElement>(null);
  const selectedOverflowTabRef = useRef<string | null>(null);
  const allTabs = gt("All tabs");
  const addView = gt("Add view");

  if (!overflowTabs?.length && !addableViews?.length) return null;

  return (
    <div ref={controlsRef} data-connected="tabbar-controls">
      {overflowTabs?.length ? (
        <Menu>
          <MenuTrigger
            data-connected="action"
            data-testid="connected-tab-overflow"
            data-overflow-control=""
            aria-label={allTabs}
          >
            <CaretDown size={13} weight="regular" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup
            align="end"
            side="bottom"
            sideOffset={6}
            aria-label={allTabs}
            data-connected="dropdown-popup"
            data-ex-glass="dropdown"
            finalFocus={() => {
              const tabId = selectedOverflowTabRef.current;
              selectedOverflowTabRef.current = null;
              if (!tabId) return true;
              const shell = controlsRef.current?.closest('[data-connected="tabbar-shell"]');
              const tab = Array.from(
                shell?.querySelectorAll<HTMLElement>('[data-connected="tab"]') ?? [],
              ).find((element) => element.dataset.dockTab === tabId);
              return tab?.querySelector<HTMLElement>('[data-connected="tab-trigger"]') ?? true;
            }}
          >
            <MenuRadioGroup
              value={activeTabId}
              onValueChange={(value) => {
                const tabId = String(value);
                selectedOverflowTabRef.current = tabId;
                onActiveTabChange(tabId);
              }}
            >
              {overflowTabs.map((tab) => {
                const TabIcon = tab.icon;
                const checked = tab.id === activeTabId;
                return (
                  <MenuRadioItem
                    key={tab.id}
                    value={tab.id}
                    closeOnClick
                    data-connected="dropdown-item"
                    data-active={checked || undefined}
                  >
                    <span data-connected="dropdown-entry">
                      <TabIcon size={14} weight="regular" aria-hidden="true" />
                      <span data-connected="dropdown-label">{tab.title}</span>
                      {checked ? (
                        <Check
                          size={12}
                          weight="regular"
                          aria-hidden="true"
                          data-connected="dropdown-check"
                        />
                      ) : null}
                    </span>
                  </MenuRadioItem>
                );
              })}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      ) : null}

      {addableViews?.length ? (
        <Menu>
          <MenuTrigger data-connected="action" data-testid="connected-tab-add" aria-label={addView}>
            <Plus size={13} weight="regular" aria-hidden="true" />
          </MenuTrigger>
          <MenuPopup
            align="end"
            side="bottom"
            sideOffset={6}
            aria-label={addView}
            data-connected="dropdown-popup"
            data-ex-glass="dropdown"
          >
            {addableViews.map(({ id, label, icon: EntryIcon, onSelect }) => (
              <MenuItem key={id} data-connected="dropdown-item" onClick={onSelect}>
                <EntryIcon size={14} weight="regular" aria-hidden="true" />
                <span data-connected="dropdown-label">{label}</span>
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
