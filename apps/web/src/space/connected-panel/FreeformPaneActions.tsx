import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { msg, useGT, useMessages } from "gt-react";
import { TreeStructure, DotsThree, type Icon, X } from "~/ui/icons";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/ui/overlays/menu";
import { getDockMoveActions, type DockSourceLocation } from "../dock/dockCommands";
import type { DockDragController } from "../dock/useDockDrag";
import {
  findViewLocation,
  getActivePaneView,
  resourcePanes,
  type SpaceLayout,
  type ViewRef,
} from "../spaceLayout";
import type { SpaceStore } from "../spaceStore";
import type { ConnectedAddableView, ConnectedTabBarProps } from "./ConnectedTabBar";
import { resolveViewTitle } from "./groupResourceTabs";
export type SpaceCloseViewsHandler = (
  group: "activity" | "resources",
  keys: string | readonly string[],
  paneIndex?: number,
  expectedRevision?: number,
) => boolean;

export interface FreeformDocking {
  readonly onManageViews?: () => void;
  readonly moreViewsLabel?: string;
  readonly terminalDirectories?: ReadonlyMap<string, string>;
  readonly isTerminalActive?: ((terminalId: string) => boolean) | undefined;
  readonly projectTitles?: ReadonlyMap<string, string>;
  readonly textOnly: boolean;
  readonly groupLabel?: string;
  readonly featuredTabs?: ConnectedTabBarProps["featuredTabs"];
  readonly startDragRef?: React.Ref<DockDragController["startTabDrag"]>;
  readonly views: readonly (Pick<ConnectedAddableView, "label" | "icon"> & {
    readonly ref: ViewRef;
  })[];
  readonly moveLabel: string;
  readonly mergeLabel: string;
  readonly focusLabel: string;
  readonly exitFocusLabel: string;
  readonly closeLabel: string;
  readonly emptyHint: string;
}

export function buildPaneMenu(
  config: FreeformDocking,
  layout: SpaceLayout,
  store: SpaceStore,
  anchor: ViewRef | null,
  addableViews: readonly ConnectedAddableView[] = [],
  paneId?: string,
): readonly ConnectedAddableView[] {
  const destination =
    paneId === undefined
      ? ({ container: "activity" } as const)
      : ({ container: "resources", paneId } as const);
  const choices = config.views.flatMap(({ ref: { resource, identityKey: id }, label, icon }) => {
    const location = findViewLocation(layout, id);
    const isAnchor = anchor?.identityKey === id;
    const local =
      paneId === undefined
        ? isAnchor || location?.container === "activity"
        : location?.container === "resources" && location.paneId === paneId;
    if (local) return [];
    return {
      id,
      label,
      icon,
      groupLabel: config.groupLabel,
      detail: location || isAnchor ? config.moveLabel : undefined,
      onSelect: () => store.openViewInPane(resource, destination),
    };
  });
  // Retain project submenus and setup actions. Bind only concrete resources to this pane.
  function inPane(entry: ConnectedAddableView): ConnectedAddableView {
    const { resource, children } = entry;
    if (children) return { ...entry, children: children.map(inPane) };
    if (!resource) return entry;
    const location = findViewLocation(layout, resourceRefIdentityKey(resource));
    const move =
      location &&
      (location.container !== destination.container ||
        (location.container === "resources" && location.paneId !== paneId));
    return {
      ...entry,
      ...(move ? { detail: config.moveLabel } : {}),
      onSelect: () => store.openViewInPane(resource, destination),
    };
  }
  const resources =
    paneId === undefined
      ? addableViews.filter(({ resource, children, setupKind }) => {
          const kind = resource?.kind ?? children?.[0]?.resource?.kind ?? setupKind;
          return kind && store.registry.get(kind)?.containers.includes("activity");
        })
      : addableViews;
  const menu = [...choices, ...resources.map(inPane)];
  if (config.onManageViews && config.moreViewsLabel) {
    menu.push({
      id: "more-views",
      label: config.moreViewsLabel,
      icon: TreeStructure,
      onSelect: config.onManageViews,
    });
  }
  return menu;
}

interface PaneActionsProps {
  readonly icon?: Icon | undefined;
  readonly config: FreeformDocking;
  readonly store: SpaceStore;
  readonly source: Exclude<DockSourceLocation, { container: "floating" }>;
  readonly view: ViewRef;
  readonly views: readonly ViewRef[];
  readonly onCloseViews?: SpaceCloseViewsHandler | undefined;
}

export function PaneActions(props: PaneActionsProps) {
  const ActionIcon = props.icon ?? DotsThree;
  const gt = useGT();
  const translate = useMessages();
  const name = resolveViewTitle(props.view, props.store.registry, translate, props.config);
  const label = gt("More actions for {name}", { name });
  const closeLabel = gt("Close {title}", { title: name });
  const closeTab = (revision?: number) => {
    if (props.onCloseViews) {
      props.onCloseViews(
        props.source.container,
        props.view.identityKey,
        props.source.container === "resources" ? props.source.paneIndex : undefined,
        revision,
      );
      return;
    }
    props.store.applyDockCommand(
      { kind: "close-tab", location: props.source, identityKey: props.view.identityKey },
      revision,
    );
  };
  return (
    <div data-connected="actions">
      <Menu>
        <MenuTrigger data-connected="action" aria-label={label}>
          <ActionIcon size={17} weight={props.icon ? "regular" : "bold"} aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup
          data-connected="dropdown-popup"
          data-ex-glass="dropdown"
          align="end"
          aria-label={label}
        >
          <PaneActionItems {...props} title={name} closeLabel={closeLabel} closeTab={closeTab} />
        </MenuPopup>
      </Menu>
      {props.config.textOnly &&
        props.source.container === "resources" &&
        props.views.length === 1 && (
          <button
            type="button"
            data-connected="action"
            data-pane-close=""
            aria-label={closeLabel}
            onClick={() => closeTab()}
          >
            <X size={14} weight="regular" aria-hidden="true" />
          </button>
        )}
    </div>
  );
}

// Resolve destinations only while the menu is mounted, never on each drag frame.
function PaneActionItems({
  config,
  store,
  source,
  view,
  views,
  title,
  closeLabel,
  closeTab,
  onCloseViews,
}: PaneActionsProps & { title: string; closeLabel: string; closeTab: (revision: number) => void }) {
  const translate = useMessages();
  const { effectiveLayout: layout, revision } = store.getSnapshot();
  const actions = getDockMoveActions(view, source, layout, store.registry, translate);
  const panes = resourcePanes(layout.resources);
  const canFocus = store.registry.get(view.resource.kind)?.containers.includes("focus");
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{title}</MenuGroupLabel>
        {canFocus && (
          <MenuItem onClick={() => store.openFocusMode(view.resource)}>
            {config.focusLabel}
          </MenuItem>
        )}
        {actions.map(({ key, command, label }) => {
          if (command.kind === "close-tab" || command.kind === "reorder-tab") return null;
          const destination =
            command.kind === "move-to-activity"
              ? layout.activity.extras
              : command.kind === "move-to-resources"
                ? panes[command.paneIndex]
                : null;
          const sibling = destination && getActivePaneView(destination);
          return (
            <MenuItem key={key} onClick={() => store.applyDockCommand(command, revision)}>
              {sibling ? (
                <>
                  {config.mergeLabel}
                  <MenuItemDetail>
                    {resolveViewTitle(sibling, store.registry, translate, config)}
                  </MenuItemDetail>
                </>
              ) : (
                label
              )}
            </MenuItem>
          );
        })}
      </MenuGroup>
      {source.container === "resources" && source.paneIndex === 0 && (
        <MenuItem onClick={() => store.setResourcesCollapsed(true)}>
          {translate(msg("Collapse resources"))}
        </MenuItem>
      )}
      {!(source.container === "activity" && source.anchor) && (
        <>
          <MenuSeparator />
          <MenuItem onClick={() => closeTab(revision)}>{closeLabel}</MenuItem>
        </>
      )}
      {views.length > 1 && !(source.container === "activity" && source.anchor) && (
        <MenuItem
          onClick={() => {
            const keys = views.map((v) => v.identityKey);
            const paneIndex = source.container === "resources" ? source.paneIndex : undefined;
            if (onCloseViews) onCloseViews(source.container, keys, paneIndex);
            else store.closeView(source.container, keys, paneIndex);
          }}
        >
          {config.closeLabel}
          <MenuItemDetail>{views.length}</MenuItemDetail>
        </MenuItem>
      )}
    </>
  );
}
