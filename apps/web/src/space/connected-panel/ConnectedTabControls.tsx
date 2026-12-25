import { useGT } from "gt-react";
import { Fragment, useRef } from "react";

import { CaretDown, Check, Plus } from "~/ui/icons";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "~/ui/overlays/menu";
import type { ConnectedAddableView, ConnectedPanelTab } from "./connectedTabGeometry";

interface AddableViewSection {
  readonly groupLabel: string | undefined;
  readonly items: ConnectedAddableView[];
}

function groupAddableViews(views: readonly ConnectedAddableView[]): AddableViewSection[] {
  const sections: AddableViewSection[] = [];
  for (const view of views) {
    const last = sections.at(-1);
    if (last && last.groupLabel === view.groupLabel) {
      last.items.push(view);
    } else {
      sections.push({ groupLabel: view.groupLabel, items: [view] });
    }
  }
  return sections;
}

function renderAddableViewEntry(entry: ConnectedAddableView) {
  const EntryIcon = entry.icon;
  if (entry.children && entry.children.length > 0) {
    return (
      <MenuSub key={entry.id}>
        <MenuSubTrigger data-connected="dropdown-item">
          <EntryIcon size={14} weight="regular" aria-hidden="true" />
          <span data-connected="dropdown-label">{entry.label}</span>
        </MenuSubTrigger>
        <MenuSubPopup data-connected="dropdown-popup" data-ex-glass="dropdown" sideOffset={4}>
          {entry.children.map((child) => {
            const ChildIcon = child.icon;
            return (
              <MenuItem key={child.id} data-connected="dropdown-item" onClick={child.onSelect}>
                <ChildIcon size={14} weight="regular" aria-hidden="true" />
                <span data-connected="dropdown-label">{child.label}</span>
                {child.detail ? <MenuItemDetail>{child.detail}</MenuItemDetail> : null}
              </MenuItem>
            );
          })}
        </MenuSubPopup>
      </MenuSub>
    );
  }
  return (
    <MenuItem key={entry.id} data-connected="dropdown-item" onClick={entry.onSelect}>
      <EntryIcon size={14} weight="regular" aria-hidden="true" />
      <span data-connected="dropdown-label">{entry.label}</span>
      {entry.detail ? <MenuItemDetail>{entry.detail}</MenuItemDetail> : null}
    </MenuItem>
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
  const controlsRef = useRef<HTMLDivElement>(null);
  const selectedOverflowTabRef = useRef<string | null>(null);
  const allTabs = gt("All tabs");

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

      {addableViews?.length ? <AddViewPicker views={addableViews} /> : null}
    </div>
  );
}

export function AddViewPicker({
  views,
  empty = false,
}: {
  readonly views: readonly ConnectedAddableView[];
  readonly empty?: boolean;
}) {
  const gt = useGT();
  const addView = gt("Add view");
  return (
    <Menu>
      <MenuTrigger
        data-connected="action"
        data-empty-picker={empty || undefined}
        data-testid="connected-tab-add"
        aria-label={addView}
      >
        <Plus size={empty ? 22 : 13} weight="regular" aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup
        align={empty ? "center" : "end"}
        side="bottom"
        sideOffset={6}
        aria-label={addView}
        data-view-picker=""
        data-connected="dropdown-popup"
        data-ex-glass="dropdown"
      >
        {groupAddableViews(views).map((section, index) => (
          <Fragment key={section.groupLabel ?? `section-${index}`}>
            {index > 0 ? <MenuSeparator /> : null}
            {section.groupLabel ? (
              <MenuGroup>
                <MenuGroupLabel>{section.groupLabel}</MenuGroupLabel>
                {section.items.map(renderAddableViewEntry)}
              </MenuGroup>
            ) : (
              section.items.map(renderAddableViewEntry)
            )}
          </Fragment>
        ))}
      </MenuPopup>
    </Menu>
  );
}
