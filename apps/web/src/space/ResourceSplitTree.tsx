import { useGT } from "gt-react";
import { useIsPresent } from "motion/react";
import { Children, type ReactNode, useLayoutEffect, useRef } from "react";
import {
  Group,
  type Layout,
  type LayoutChangedMeta,
  Panel,
  Separator,
  useGroupRef,
} from "react-resizable-panels";

import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { resourcePaneEdgeZone, resourcePaneFloatZone, type DockZoneKind } from "./dock/dockZones";
import { useSeparatorResize } from "./layout/useSeparatorResize";
import {
  clampSplitRatio,
  type LayoutChange,
  type LayoutNode,
  type LayoutOutletBinder,
  type LayoutOutletSlot,
  type ResourcePresentation,
  resourceOutletSlot,
  resourcePanes,
  type ResourcesSlotLayout,
  type SplitNode,
} from "./spaceLayout";

export interface PaneChrome {
  readonly header: ReactNode;
  readonly subheader: ReactNode;
  readonly empty?: ReactNode;
}

interface SplitEngine {
  readonly minimumWidth: (node: LayoutNode) => number;
  readonly emitSurfaceChange: (change: LayoutChange) => void;
  readonly getLatestRevision: () => number;
  readonly readRevision: () => number;
}

export function ResourceSplitTree({
  resources,
  presentation,
  chrome,
  bindOutlet,
  tabPanelIdBase,
  engine,
  showDockZones = false,
  registerDockZone,
}: {
  readonly resources: ResourcesSlotLayout;
  readonly presentation: ResourcePresentation;
  readonly chrome: ReadonlyMap<string, PaneChrome>;
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelIdBase?: string | undefined;
  readonly engine: SplitEngine;
  readonly showDockZones?: boolean;
  readonly registerDockZone?:
    | ((kind: DockZoneKind, element: HTMLElement | null) => void)
    | undefined;
}) {
  const panes = resourcePanes(resources);
  const focused = panes.find((pane) => pane.views.length > 0) ?? panes[0];
  const visible =
    presentation === "focus" ? panes.filter((pane) => pane.id === focused?.id) : panes;

  if (presentation !== "dock") {
    return (
      <>
        {visible.map((pane) => (
          <PaneFrame
            key={pane.id}
            paneId={pane.id}
            index={panes.findIndex((entry) => entry.id === pane.id)}
            presentation={presentation}
            chrome={chrome.get(pane.id)}
            bindOutlet={bindOutlet}
            tabPanelIdBase={tabPanelIdBase}
            showDockZones={false}
          />
        ))}
      </>
    );
  }

  return (
    <LayoutBranch
      node={resources.root}
      panes={panes}
      chrome={chrome}
      bindOutlet={bindOutlet}
      tabPanelIdBase={tabPanelIdBase}
      engine={engine}
      showDockZones={showDockZones}
      registerDockZone={registerDockZone}
    />
  );
}

function LayoutBranch({
  node,
  panes,
  chrome,
  bindOutlet,
  tabPanelIdBase,
  engine,
  showDockZones,
  registerDockZone,
}: {
  readonly node: LayoutNode;
  readonly panes: ReturnType<typeof resourcePanes>;
  readonly chrome: ReadonlyMap<string, PaneChrome>;
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelIdBase?: string | undefined;
  readonly engine: SplitEngine;
  readonly showDockZones: boolean;
  readonly registerDockZone?:
    | ((kind: DockZoneKind, element: HTMLElement | null) => void)
    | undefined;
}) {
  if (node.kind === "pane") {
    return (
      <PaneFrame
        paneId={node.id}
        index={panes.findIndex((entry) => entry.id === node.id)}
        presentation="dock"
        chrome={chrome.get(node.id)}
        bindOutlet={bindOutlet}
        tabPanelIdBase={tabPanelIdBase}
        showDockZones={showDockZones}
        registerDockZone={registerDockZone}
      />
    );
  }
  return (
    <SplitBranch node={node} engine={engine}>
      <LayoutBranch
        node={node.first}
        panes={panes}
        chrome={chrome}
        bindOutlet={bindOutlet}
        tabPanelIdBase={tabPanelIdBase}
        engine={engine}
        showDockZones={showDockZones}
        registerDockZone={registerDockZone}
      />
      <LayoutBranch
        node={node.second}
        panes={panes}
        chrome={chrome}
        bindOutlet={bindOutlet}
        tabPanelIdBase={tabPanelIdBase}
        engine={engine}
        showDockZones={showDockZones}
        registerDockZone={registerDockZone}
      />
    </SplitBranch>
  );
}

function SplitBranch({
  node,
  engine,
  children,
}: {
  readonly node: SplitNode;
  readonly engine: SplitEngine;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const groupRef = useGroupRef();
  const separatorRef = useRef<HTMLDivElement | null>(null);
  const firstId = `split-${node.id}-a`;
  const secondId = `split-${node.id}-b`;
  const ratio = clampSplitRatio(node.ratio);
  const horizontal = node.orientation === "horizontal";
  const { revisionRef } = useSeparatorResize({
    engine,
    separatorRef,
    enabled: true,
    orientation: node.orientation,
    restore: () => {
      const pct = clampSplitRatio(node.ratio) * 100;
      groupRef.current?.setLayout({ [firstId]: pct, [secondId]: 100 - pct });
    },
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- replays a restored split ratio into the mounted group
  useLayoutEffect(() => {
    if (revisionRef.current !== null) return;
    const current = groupRef.current?.getLayout()[firstId];
    const pct = ratio * 100;
    if (typeof current === "number" && Math.abs(current - pct) >= 0.5) {
      groupRef.current?.setLayout({ [firstId]: pct, [secondId]: 100 - pct });
    }
  }, [firstId, groupRef, ratio, revisionRef, secondId]);

  const handleLayoutChanged = (layout: Layout, meta: LayoutChangedMeta) => {
    if (!meta.isUserInteraction) return;
    const panePct = layout[firstId];
    if (typeof panePct !== "number" || !Number.isFinite(panePct)) return;
    const nextRatio = clampSplitRatio(panePct / 100);
    if (Math.abs(nextRatio - ratio) < 0.005) return;
    engine.emitSurfaceChange({
      kind: "split-commit",
      revision: revisionRef.current ?? engine.readRevision(),
      splitId: node.id,
      ratio: nextRatio,
    });
  };

  return (
    <Group
      orientation={node.orientation}
      groupRef={groupRef}
      data-ex-split-group=""
      data-split-id={node.id}
      onLayoutChanged={handleLayoutChanged}
    >
      <Panel
        id={firstId}
        defaultSize={`${Math.round(ratio * 100)}%`}
        minSize={horizontal ? engine.minimumWidth(node.first) : "25%"}
        maxSize="75%"
      >
        {Children.toArray(children)[0]}
      </Panel>
      <Separator
        id={`${node.id}-separator`}
        elementRef={separatorRef}
        data-ex-split-separator=""
        data-orientation={node.orientation}
        aria-label={gt("Resize split resource panes")}
      />
      <Panel
        id={secondId}
        minSize={horizontal ? engine.minimumWidth(node.second) : "25%"}
        maxSize="75%"
      >
        {Children.toArray(children)[1]}
      </Panel>
    </Group>
  );
}

function OutletHost({
  slot,
  outletName,
  paneId,
  tabPanelId,
  bindOutlet,
}: {
  readonly slot: LayoutOutletSlot;
  readonly outletName: string;
  readonly paneId: string;
  readonly tabPanelId: string | undefined;
  readonly bindOutlet: LayoutOutletBinder;
}) {
  const isPresent = useIsPresent();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const bindRef = useRef(bindOutlet);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the outlet binder current without rebinding the DOM host
  useLayoutEffect(() => {
    bindRef.current = bindOutlet;
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- binds the outlet host on mount and evacuates keep-alive portals before unmount
  useLayoutEffect(() => {
    const element = nodeRef.current;
    if (!isPresent || !element) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) bindRef.current(slot, element);
    });
    return () => {
      cancelled = true;
      bindRef.current(slot, null, element);
    };
  }, [isPresent, slot]);
  return (
    <div
      ref={nodeRef}
      data-ex-outlet={outletName}
      tabIndex={outletName === "focus" ? -1 : undefined}
      data-pane-id={paneId}
      id={tabPanelId}
      role={tabPanelId ? "tabpanel" : undefined}
      className="min-h-0 flex-1"
    />
  );
}

function PaneFrame({
  paneId,
  index,
  presentation,
  chrome,
  bindOutlet,
  tabPanelIdBase,
  showDockZones,
  registerDockZone,
}: {
  readonly paneId: string;
  readonly index: number;
  readonly presentation: ResourcePresentation;
  readonly chrome: PaneChrome | undefined;
  readonly bindOutlet: LayoutOutletBinder;
  readonly tabPanelIdBase?: string | undefined;
  readonly showDockZones: boolean;
  readonly registerDockZone?:
    | ((kind: DockZoneKind, element: HTMLElement | null) => void)
    | undefined;
}) {
  const slot = resourceOutletSlot(Math.max(0, index), paneId);
  const outletName =
    presentation === "sheet" && index === 0
      ? "sheet"
      : presentation === "focus"
        ? "focus"
        : index <= 0
          ? "resources"
          : `resources-${paneId}`;
  return (
    <div
      data-connected="panel"
      data-pane-id={paneId}
      className="flex h-full min-h-0 min-w-0 flex-col"
    >
      {chrome ? (
        <>
          <div data-connected={presentation === "sheet" ? "sheet-tabs" : "strip"}>
            {chrome.header}
          </div>
          <RevealDisclosure open={chrome.subheader != null}>{chrome.subheader}</RevealDisclosure>
        </>
      ) : null}
      {chrome?.empty ?? (
        <OutletHost
          slot={slot}
          outletName={outletName}
          paneId={paneId}
          tabPanelId={
            tabPanelIdBase ? `${tabPanelIdBase}-resources-panel-${Math.max(0, index)}` : undefined
          }
          bindOutlet={bindOutlet}
        />
      )}
      {showDockZones && registerDockZone ? (
        <>
          <div
            data-dock="float-zone"
            ref={(element) => registerDockZone(resourcePaneFloatZone(paneId), element)}
          />
          {(["top", "right", "bottom", "left"] as const).map((edge) => (
            <div
              key={edge}
              data-dock="split-zone"
              data-side={edge}
              ref={(element) => registerDockZone(resourcePaneEdgeZone(paneId, edge), element)}
            />
          ))}
        </>
      ) : null}
    </div>
  );
}
