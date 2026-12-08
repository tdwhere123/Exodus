import { useGT, useMessages } from "gt-react";
import type {
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";

import type { MessageResolver } from "~/i18n/messages";
import { ArrowsInSimple, ArrowsOutSimple, File, X } from "~/ui/icons";
import { TabStrip } from "~/ui/navigation/TabStrip";
import type { DockSourceLocation } from "../dock/dockCommands";
import { resourcePaneTabsZone } from "../dock/dockZones";
import type { DockDragController } from "../dock/useDockDrag";
import type { PaneChrome } from "../ResourceSplitTree";
import type { ResourcePresentation, ResourcesPaneLayout, ViewRef } from "../spaceLayout";
import type { SpaceStore } from "../spaceStore";
import { describeResourceKind, describeResourceTitle, type ViewRegistry } from "../viewRegistry";
import { type ConnectedAddableView, ConnectedTabBar } from "./ConnectedTabBar";
import {
  groupResourceTabs,
  resolveActiveGroupedTabId,
  type ResourceTabItem,
} from "./groupResourceTabs";

function resolveWorkspaceTabTitle(
  viewRef: ViewRef,
  registry: ViewRegistry,
  translate: MessageResolver,
): string {
  const manifest = registry.get(viewRef.resource.kind);
  return manifest
    ? manifest.title(viewRef.resource as never, translate)
    : describeResourceTitle(viewRef.resource, translate);
}

function resolveWorkspaceTabIcon(viewRef: ViewRef, registry: ViewRegistry) {
  return (
    registry.get(viewRef.resource.kind)?.icon ?? describeResourceKind(viewRef.resource.kind).icon
  );
}

export interface ActivityTabsBarProps {
  readonly idBase: string;
  readonly anchorViewRef: ViewRef | null;
  readonly extraViews: readonly ViewRef[];
  readonly activeExtraKey: string | null;
  readonly registry: ViewRegistry;
  readonly store: SpaceStore;
  readonly dockDrag: DockDragController;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly suppressLayoutAnimation: boolean;
  readonly onContextMenu: (
    viewRef: ViewRef,
    source: DockSourceLocation,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
}

const ANCHOR_TAB_ID = "__activity-anchor__";

export function ActivityTabsBar({
  idBase,
  anchorViewRef,
  extraViews,
  activeExtraKey,
  registry,
  store,
  dockDrag,
  addableViews,
  suppressLayoutAnimation,
  onContextMenu,
}: ActivityTabsBarProps) {
  const gt = useGT();
  const translate = useMessages();
  if (extraViews.length === 0) return null;

  const tabs = [
    ...(anchorViewRef
      ? [
          {
            id: ANCHOR_TAB_ID,
            title: resolveWorkspaceTabTitle(anchorViewRef, registry, translate),
            icon: resolveWorkspaceTabIcon(anchorViewRef, registry),
            closable: false,
            dockable: false,
          },
        ]
      : []),
    ...extraViews.map((view) => ({
      id: view.identityKey,
      title: resolveWorkspaceTabTitle(view, registry, translate),
      icon: resolveWorkspaceTabIcon(view, registry),
      closable: true,
    })),
  ];
  const target = dockDrag.dragState?.target;

  return (
    <div data-ex-activity-tabs="">
      <ConnectedTabBar
        tabs={tabs}
        activeTabId={activeExtraKey ?? ANCHOR_TAB_ID}
        onActiveTabChange={(tabId) =>
          store.activateView("activity", tabId === ANCHOR_TAB_ID ? null : tabId)
        }
        onCloseTab={(tabId) => {
          if (tabId !== ANCHOR_TAB_ID) store.closeView("activity", tabId);
        }}
        idBase={`${idBase}-activity`}
        panelId={`${idBase}-activity-panel`}
        ariaLabel={gt("Activity views")}
        variant="sheet"
        addableViews={addableViews}
        suppressLayoutAnimation={suppressLayoutAnimation}
        dropInsertIndex={
          target?.kind === "activity-tabs" && dockDrag.dragState?.command
            ? Math.max(anchorViewRef ? 1 : 0, target.insertIndex ?? 0)
            : null
        }
        dockZoneRef={(el) => dockDrag.registerZone("activity-tabs", el)}
        onTabDragStart={(tabId, event) => {
          if (tabId === ANCHOR_TAB_ID) return;
          const target = extraViews.find((view) => view.identityKey === tabId);
          if (!target) return;
          dockDrag.startTabDrag(
            {
              viewRef: target,
              title: resolveWorkspaceTabTitle(target, registry, translate),
              icon: resolveWorkspaceTabIcon(target, registry),
              source: { container: "activity" },
            },
            event,
          );
        }}
        onTabContextMenu={(tabId, event) => {
          if (tabId === ANCHOR_TAB_ID) return;
          const target = extraViews.find((view) => view.identityKey === tabId);
          if (target) onContextMenu(target, { container: "activity" }, event);
        }}
      />
    </div>
  );
}

export interface ResourcePaneChromeInput {
  readonly idBase: string;
  readonly pane: ResourcesPaneLayout;
  readonly paneIndex: number;
  readonly variant: "connected" | "sheet";
  readonly presentation: ResourcePresentation;
  readonly activePane0View: ViewRef | null;
  readonly registry: ViewRegistry;
  readonly store: SpaceStore;
  readonly dockDrag: DockDragController;
  readonly suppressLayoutAnimation: boolean;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly gt: ReturnType<typeof useGT>;
  readonly translate: MessageResolver;
  readonly onContextMenu: (
    viewRef: ViewRef,
    source: DockSourceLocation,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
}

export function buildResourcePaneChrome({
  idBase,
  pane,
  paneIndex,
  variant,
  presentation,
  activePane0View,
  registry,
  store,
  dockDrag,
  suppressLayoutAnimation,
  addableViews,
  gt,
  translate,
  onContextMenu,
}: ResourcePaneChromeInput): PaneChrome {
  const grouped: readonly ResourceTabItem[] = groupResourceTabs(
    pane.views,
    pane.activeKey,
    registry,
    translate,
  );
  const activeGroupedId = resolveActiveGroupedTabId(grouped, pane.activeKey);
  const activeItem = grouped.find((item) => item.id === activeGroupedId) ?? null;
  const zoneKind = resourcePaneTabsZone(pane.id);
  const source = { container: "resources" as const, paneIndex, paneId: pane.id };
  const dropIndex =
    dockDrag.dragState?.command && dockDrag.dragState.target?.kind === zoneKind
      ? dockDrag.dragState.target.insertIndex
      : null;

  const findViewRef = (tabId: string): ViewRef | null => {
    const item = grouped.find((entry) => entry.id === tabId);
    if (!item) return null;
    return (
      item.viewRefs.find((view) => view.identityKey === item.activeViewKey) ??
      item.viewRefs[0] ??
      null
    );
  };

  const handleDragStart = (tabId: string, event: ReactPointerEvent<HTMLElement>) => {
    const viewRef = findViewRef(tabId);
    if (!viewRef) return;
    dockDrag.startTabDrag(
      {
        viewRef,
        title: resolveWorkspaceTabTitle(viewRef, registry, translate),
        icon: resolveWorkspaceTabIcon(viewRef, registry),
        source,
        includeFiles: grouped.some((item) => item.id === tabId && item.kind === "file-group"),
      },
      event,
    );
  };

  const header = (
    <>
      <ConnectedTabBar
        tabs={grouped.map((item) => ({
          id: item.id,
          title: item.title,
          icon: item.icon,
          closable: item.closable,
          dockBeforeKey: item.viewRefs[0]?.identityKey,
        }))}
        activeTabId={activeGroupedId}
        onActiveTabChange={(tabId) => {
          const item = grouped.find((entry) => entry.id === tabId);
          if (item) store.activateView("resources", item.activeViewKey, paneIndex);
        }}
        onCloseTab={(tabId) => {
          const item = grouped.find((entry) => entry.id === tabId);
          if (!item) return;
          store.closeView(
            "resources",
            item.viewRefs.map((view) => view.identityKey),
            paneIndex,
          );
        }}
        idBase={`${idBase}-resources-${paneIndex}-${variant}`}
        panelId={`${idBase}-resources-panel-${paneIndex}`}
        ariaLabel={paneIndex === 0 ? gt("Resources") : gt("Resource pane")}
        variant={variant}
        suppressLayoutAnimation={suppressLayoutAnimation}
        addableViews={paneIndex === 0 ? addableViews : undefined}
        dropInsertIndex={dropIndex}
        dockZoneRef={(el) => dockDrag.registerZone(zoneKind, el)}
        onTabDragStart={handleDragStart}
        onTabContextMenu={(tabId, event) => {
          const viewRef = findViewRef(tabId);
          if (viewRef) onContextMenu(viewRef, source, event);
        }}
      />
      {paneIndex === 0 ? (
        <div data-connected="actions">
          {presentation === "focus" ? (
            <button
              type="button"
              data-connected="action"
              aria-label={gt("Exit focus mode")}
              onClick={() => store.popTemporaryLayer()}
            >
              <ArrowsInSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          ) : activePane0View &&
            (registry.get(activePane0View.resource.kind)?.containers.includes("focus") ?? true) ? (
            <button
              type="button"
              data-connected="action"
              aria-label={gt("Focus mode")}
              onClick={() =>
                store.openFocusMode(
                  undefined,
                  resolveWorkspaceTabTitle(activePane0View, registry, translate),
                )
              }
            >
              <ArrowsOutSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            data-connected="action"
            aria-label={gt("Collapse resources")}
            onClick={() => store.setResourcesCollapsed(true)}
          >
            <X size={14} weight="regular" aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </>
  );

  const subheader =
    activeItem?.kind === "file-group" && activeItem.viewRefs.length >= 2 ? (
      <TabStrip
        ariaLabel={gt("Open files")}
        activeId={activeItem.activeViewKey}
        onActivate={(identityKey) => store.activateView("resources", identityKey, paneIndex)}
        onClose={(identityKey) => store.closeView("resources", identityKey, paneIndex)}
        onKeyboardClose={(identityKey, trigger) => {
          const panel = trigger.closest('[data-connected="panel"]');
          // Read the store-selected neighbor from the committed DOM, including a different resource kind.
          flushSync(() => store.closeView("resources", identityKey, paneIndex));
          const next =
            panel?.querySelector<HTMLElement>(
              '[data-slot="tab-strip"]:not([inert]) [role="tab"][aria-selected="true"]',
            ) ??
            panel?.querySelector<HTMLElement>(
              '[data-connected="tab-trigger"][aria-selected="true"]',
            );
          next?.focus();
        }}
        items={activeItem.viewRefs.map((view) => ({
          id: view.identityKey,
          label: resolveWorkspaceTabTitle(view, registry, translate),
          icon: <File size={13} weight="regular" aria-hidden="true" />,
          closable: true,
        }))}
      />
    ) : null;

  const empty =
    paneIndex === 0 && pane.views.length === 0 ? (
      <div data-ex-empty-slot="">
        <h2 className="m-0 text-sm font-semibold text-(color:--ex-text)">{gt("No views open")}</h2>
        {addableViews?.length ? <span>{gt("Use + to add a view.")}</span> : null}
        <span className="max-w-[28ch]">
          {gt("Files and Git need a project. You can chat without one.")}
        </span>
      </div>
    ) : null;

  return { header, subheader, empty };
}
