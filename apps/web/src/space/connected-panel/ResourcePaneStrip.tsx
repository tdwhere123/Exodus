import { useGT, useMessages } from "gt-react";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

import type { MessageResolver } from "~/i18n/messages";
import { ArrowsInSimple, ArrowsOutSimple, File, Layout, X } from "~/ui/icons";
import { TabStrip } from "~/ui/navigation/TabStrip";
import type { DockSourceLocation } from "../dock/dockCommands";
import { resourcePaneTabsZone } from "../dock/dockZones";
import type { DockDragController } from "../dock/useDockDrag";
import type { PaneChrome } from "../ResourceSplitTree";
import {
  getActivePaneView,
  type ResourcePresentation,
  type ResourcesPaneLayout,
  type ViewRef,
} from "../spaceLayout";
import type { SpaceStore } from "../spaceStore";
import type { ViewRegistry } from "../viewRegistry";
import { type ConnectedAddableView, ConnectedTabBar } from "./ConnectedTabBar";
import {
  PaneActions,
  type FreeformDocking,
  type SpaceCloseViewsHandler,
} from "./FreeformPaneActions";
import {
  resolveViewTitle,
  resolveViewIcon,
  groupResourceTabs,
  resolveActiveGroupedTabId,
  type ResourceTabItem,
} from "./groupResourceTabs";

export interface ActivityTabsBarProps {
  readonly freeformDocking?: FreeformDocking | undefined;
  readonly idBase: string;
  readonly anchorViewRef: ViewRef | null;
  readonly extraViews: readonly ViewRef[];
  readonly activeExtraKey: string | null;
  readonly registry: ViewRegistry;
  readonly store: SpaceStore;
  readonly dockDrag: DockDragController;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly suppressLayoutAnimation: boolean;
  readonly onCloseViews?: SpaceCloseViewsHandler | undefined;
  readonly onContextMenu: (
    viewRef: ViewRef,
    source: DockSourceLocation,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
}

const ANCHOR_TAB_ID = "__activity-anchor__";

export function ActivityTabsBar({
  freeformDocking,
  idBase,
  anchorViewRef,
  extraViews,
  activeExtraKey,
  registry,
  store,
  dockDrag,
  addableViews,
  suppressLayoutAnimation,
  onCloseViews,
  onContextMenu,
}: ActivityTabsBarProps) {
  const gt = useGT();
  const translate = useMessages();
  const active =
    activeExtraKey === null
      ? anchorViewRef
      : extraViews.find((view) => view.identityKey === activeExtraKey);
  if (extraViews.length === 0 && !addableViews?.length && !(freeformDocking && anchorViewRef))
    return null;
  const sourceFor = (view: ViewRef) => ({
    container: "activity" as const,
    anchor: view === anchorViewRef,
  });
  const viewFor = (tabId: string) =>
    tabId === ANCHOR_TAB_ID ? anchorViewRef : extraViews.find((view) => view.identityKey === tabId);
  const titleFor = (view: ViewRef) => resolveViewTitle(view, registry, translate, freeformDocking);
  const iconFor = (view: ViewRef) =>
    freeformDocking?.views.find((entry) => entry.ref.identityKey === view.identityKey)?.icon ??
    resolveViewIcon(view, registry);

  const tabs = [
    ...(anchorViewRef
      ? [
          {
            id: ANCHOR_TAB_ID,
            title: titleFor(anchorViewRef),
            icon: resolveViewIcon(anchorViewRef, registry),
            closable: false,
            dockable: !!freeformDocking,
          },
        ]
      : []),
    ...extraViews.map((view) => ({
      id: view.identityKey,
      title: titleFor(view),
      icon: iconFor(view),
      closable: true,
    })),
  ];
  const singleConversation =
    freeformDocking?.textOnly === true &&
    tabs.length === 1 &&
    active?.resource.kind === "conversation";
  const target = dockDrag.dragState?.target;

  return (
    <>
      <div data-ex-activity-tabs="" data-connected={freeformDocking ? "strip" : undefined}>
        <ConnectedTabBar
          textOnly={freeformDocking?.textOnly}
          showDragHandle={singleConversation}
          showSingleTabClose={!freeformDocking}
          featuredTabs={freeformDocking?.featuredTabs}
          tabs={tabs}
          activeTabId={activeExtraKey ?? ANCHOR_TAB_ID}
          onActiveTabChange={(tabId) =>
            store.activateView("activity", tabId === ANCHOR_TAB_ID ? null : tabId)
          }
          onCloseTab={(tabId) => {
            if (tabId === ANCHOR_TAB_ID) return false;
            return onCloseViews
              ? onCloseViews("activity", tabId)
              : store.closeView("activity", tabId);
          }}
          idBase={`${idBase}-activity`}
          panelId={`${idBase}-activity-panel`}
          ariaLabel={gt("Activity views")}
          variant={freeformDocking ? "connected" : "sheet"}
          addableViews={addableViews}
          suppressLayoutAnimation={suppressLayoutAnimation}
          dropInsertIndex={
            target?.kind === "activity-tabs" && dockDrag.dragState?.command
              ? Math.max(anchorViewRef ? 1 : 0, target.insertIndex ?? 0)
              : null
          }
          dockZoneRef={(el) => dockDrag.registerZone("activity-tabs", el)}
          onTabDragStart={(tabId, event) => {
            const target = viewFor(tabId);
            if (!target) return;
            dockDrag.startTabDrag(
              {
                viewRef: target,
                title: titleFor(target),
                icon: iconFor(target),
                source: sourceFor(target),
              },
              event,
            );
          }}
          onTabContextMenu={(tabId, event) => {
            const target = viewFor(tabId);
            if (target) onContextMenu(target, sourceFor(target), event);
          }}
        />
        {freeformDocking && active && (
          <PaneActions
            icon={Layout}
            config={freeformDocking}
            store={store}
            source={sourceFor(active)}
            view={active}
            views={extraViews}
            onCloseViews={onCloseViews}
          />
        )}
      </div>
      {tabs.length === 0 && freeformDocking && (
        <div data-ex-empty-slot="">{freeformDocking.emptyHint}</div>
      )}
    </>
  );
}

export interface ResourcePaneChromeInput {
  readonly freeformDocking?: FreeformDocking | undefined;
  readonly idBase: string;
  readonly pane: ResourcesPaneLayout;
  readonly paneIndex: number;
  readonly variant: "connected" | "sheet";
  readonly presentation: ResourcePresentation;
  readonly registry: ViewRegistry;
  readonly store: SpaceStore;
  readonly dockDrag: DockDragController;
  readonly suppressLayoutAnimation: boolean;
  readonly addableViews?: readonly ConnectedAddableView[] | undefined;
  readonly gt: ReturnType<typeof useGT>;
  readonly translate: MessageResolver;
  readonly onCloseViews?: SpaceCloseViewsHandler | undefined;
  readonly onContextMenu: (
    viewRef: ViewRef,
    source: DockSourceLocation,
    event: ReactMouseEvent<HTMLElement>,
  ) => void;
}

export function buildResourcePaneChrome({
  freeformDocking,
  idBase,
  pane,
  paneIndex,
  variant,
  presentation,
  registry,
  store,
  dockDrag,
  suppressLayoutAnimation,
  addableViews,
  gt,
  translate,
  onCloseViews,
  onContextMenu,
}: ResourcePaneChromeInput): PaneChrome {
  const foldFiles = !freeformDocking;
  const active = getActivePaneView(pane);
  const grouped: readonly ResourceTabItem[] = groupResourceTabs(
    pane.views,
    pane.activeKey,
    registry,
    translate,
    foldFiles,
    freeformDocking,
  );
  const activeGroupedId = resolveActiveGroupedTabId(grouped, pane.activeKey);
  const activeItem = grouped.find((item) => item.id === activeGroupedId) ?? null;
  const zoneKind = resourcePaneTabsZone(pane.id);
  const source = { container: "resources" as const, paneIndex, paneId: pane.id, foldFiles };
  const tabIcon = (item: ResourceTabItem) =>
    foldFiles
      ? item.icon
      : (freeformDocking.views.find((entry) => entry.ref.identityKey === item.id)?.icon ??
        item.icon);
  const dropIndex =
    dockDrag.dragState?.command && dockDrag.dragState.target?.kind === zoneKind
      ? dockDrag.dragState.target.insertIndex
      : null;

  const activeView = (item: ResourceTabItem) =>
    item.viewRefs.find((view) => view.identityKey === item.activeViewKey) ?? item.viewRefs[0];

  const handleDragStart = (tabId: string, event: ReactPointerEvent<HTMLElement>) => {
    const item = grouped.find((entry) => entry.id === tabId);
    const viewRef = item && activeView(item);
    if (!item || !viewRef) return;
    dockDrag.startTabDrag(
      {
        viewRef,
        title: resolveViewTitle(viewRef, registry, translate, freeformDocking),
        icon: tabIcon(item),
        source,
        includeFiles: item.kind === "file-group",
      },
      event,
    );
  };

  const header = (
    <>
      <ConnectedTabBar
        textOnly={freeformDocking?.textOnly}
        showSingleTabClose={!freeformDocking}
        featuredTabs={freeformDocking?.featuredTabs}
        tabs={grouped.map((item) => {
          const resource = activeView(item)?.resource;
          return {
            id: item.id,
            title: item.title,
            directory:
              resource?.kind === "terminal"
                ? freeformDocking?.terminalDirectories?.get(resource.terminalId)
                : undefined,
            icon: tabIcon(item),
            closable: item.closable,
            dockBeforeKey: item.viewRefs[0]?.identityKey,
          };
        })}
        activeTabId={activeGroupedId}
        onActiveTabChange={(tabId) => {
          const item = grouped.find((entry) => entry.id === tabId);
          if (item) store.activateView("resources", item.activeViewKey, paneIndex);
        }}
        onCloseTab={(tabId) => {
          const item = grouped.find((entry) => entry.id === tabId);
          if (!item) return false;
          const keys = item.viewRefs.map((view) => view.identityKey);
          return onCloseViews
            ? onCloseViews("resources", keys, paneIndex)
            : store.closeView("resources", keys, paneIndex);
        }}
        idBase={`${idBase}-resources-${paneIndex}-${variant}`}
        panelId={`${idBase}-resources-panel-${paneIndex}`}
        ariaLabel={paneIndex === 0 ? gt("Resources") : gt("Resource pane")}
        variant={variant}
        suppressLayoutAnimation={suppressLayoutAnimation}
        addableViews={addableViews}
        dropInsertIndex={dropIndex}
        dockZoneRef={(el) => dockDrag.registerZone(zoneKind, el)}
        onTabDragStart={handleDragStart}
        onTabContextMenu={(tabId, event) => {
          const item = grouped.find((entry) => entry.id === tabId);
          const viewRef = item && activeView(item);
          if (viewRef) onContextMenu(viewRef, source, event);
        }}
      />
      {freeformDocking && active && presentation !== "focus" ? (
        <PaneActions
          icon={Layout}
          config={freeformDocking}
          store={store}
          source={source}
          view={active}
          views={pane.views}
          onCloseViews={onCloseViews}
        />
      ) : paneIndex === 0 ? (
        <div data-connected="actions">
          {presentation === "focus" ? (
            <button
              type="button"
              data-connected="action"
              aria-label={freeformDocking?.exitFocusLabel ?? gt("Exit focus mode")}
              onClick={() => store.popTemporaryLayer()}
            >
              <ArrowsInSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          ) : active &&
            (registry.get(active.resource.kind)?.containers.includes("focus") ?? true) ? (
            <button
              type="button"
              data-connected="action"
              data-ex-focus-trigger=""
              aria-label={gt("Focus mode")}
              onClick={() => store.openFocusMode()}
            >
              <ArrowsOutSimple size={14} weight="regular" aria-hidden="true" />
            </button>
          ) : null}
          {presentation === "dock" && (
            <button
              type="button"
              data-connected="action"
              aria-label={gt("Collapse resources")}
              onClick={() => store.setResourcesCollapsed(true)}
            >
              <X size={14} weight="regular" aria-hidden="true" />
            </button>
          )}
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
          label: resolveViewTitle(view, registry, translate),
          icon: <File size={13} weight="regular" aria-hidden="true" />,
          closable: true,
        }))}
      />
    ) : null;

  const empty =
    paneIndex === 0 && pane.views.length === 0 ? (
      freeformDocking ? (
        <div data-ex-empty-slot="">{freeformDocking.emptyHint}</div>
      ) : (
        <div data-ex-empty-slot="">
          <h2 className="m-0 text-sm font-semibold text-(color:--ex-text)">
            {gt("No views open")}
          </h2>
          {addableViews?.length ? <span>{gt("Use + to add a view.")}</span> : null}
          <span className="max-w-[28ch]">
            {gt("Files and Git need a project. You can chat without one.")}
          </span>
        </div>
      )
    ) : null;

  return { header, subheader, empty };
}
