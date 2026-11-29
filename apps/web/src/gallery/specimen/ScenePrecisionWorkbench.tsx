import { useMessages } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { Group, Panel, Separator } from "react-resizable-panels";

import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import { GitWorkbench } from "~/domains/git/workbench/GitWorkbench";
import { observeResize } from "~/lib/observeResize";
import { GenericResourceCard } from "~/space/GenericResourceCard";
import { ConnectedRightPanel } from "~/space/connected-panel/ConnectedRightPanel";
import {
  groupResourceTabs,
  resolveActiveGroupedTabId,
} from "~/space/connected-panel/groupResourceTabs";
import { DockContextMenu } from "~/space/dock/DockContextMenu";
import { DockGhost } from "~/space/dock/DockGhost";
import { DragChip } from "~/space/dock/DragChip";
import { getDockMoveActions, type DockMoveAction } from "~/space/dock/dockCommands";
import { useDockDrag } from "~/space/dock/useDockDrag";
import { type ResourcesPaneLayout } from "~/space/spaceLayout";
import {
  BookOpen,
  CornersIn,
  CornersOut,
  Files,
  GitBranch,
  GitDiff,
  SidebarSimple,
  TerminalWindow,
} from "~/ui/icons";
import { TabStrip } from "~/ui/navigation/TabStrip";

import { StudyConversation } from "./SceneStudyChat";
import { RoomConversation } from "./conversation/RoomConversation";
import { WorkerDetail } from "./conversation/WorkerDetail";

import { COPY, type SpecimenContext } from "./specimenData";
import { pick } from "./i18n/localizedCopy";
import { SpecimenDocTab } from "./workbench/SpecimenDocTab";

import { NOTES_DOC_PATH, PREVIEW, TERMINAL, WORKBENCH_RESOURCES } from "./workbench/workbenchData";

function Workbench({ context }: { context: SpecimenContext }) {
  const { spaceStore: store, spaceSnapshot: snapshot, locale, appearance } = context;
  const translate = useMessages();
  const region = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [focused, setFocused] = useState(false);
  const [sheetPane, setSheetPane] = useState<0 | 1>(0);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    actions: readonly DockMoveAction[];
    revision: number;
    trigger: HTMLElement;
  } | null>(null);
  const { actionStatus, ...git } = context.git;
  const files = [...(git.staged ?? []), ...(git.unstaged ?? [])];
  const bring = (label: string) =>
    context.activity.reference(context.draftKey, git.currentBranch + " · " + label);
  const layout = snapshot.effectiveLayout;
  const resources = layout.resources;
  const drag = useDockDrag({
    layout,
    revision: snapshot.revision,
    registry: store.registry,
    onCommit: store.applyDockCommand,
  });
  const { dragState, settlingGhost } = drag;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- sheet presentation depends on the measured workspace after the rail and frame take their share
  useLayoutEffect(() => {
    const el = region.current;
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth < 724);
    measure();
    return observeResize(el, measure);
  }, []);
  const pool = [
    {
      id: "diff",
      label: pick({ zh: "差异", en: "Diff" }, locale),
      icon: GitDiff,
      resources: [WORKBENCH_RESOURCES[0]],
    },
    {
      id: "git",
      label: pick({ zh: "Git", en: "Git" }, locale),
      icon: GitBranch,
      resources: [WORKBENCH_RESOURCES[1]],
    },
    {
      id: "file",
      label: pick({ zh: "文件", en: "Files" }, locale),
      icon: Files,
      resources: WORKBENCH_RESOURCES.slice(2),
    },
    {
      id: "terminal",
      label: pick({ zh: "终端", en: "Terminal" }, locale),
      icon: TerminalWindow,
      resources: [TERMINAL],
    },
    {
      id: "preview",
      label: pick({ zh: "预览", en: "Preview" }, locale),
      icon: BookOpen,
      resources: [PREVIEW],
    },
  ];
  function content(ref: ResourceRef | undefined, index: 0 | 1) {
    if (ref && snapshot.viewAvailabilityOverrides[ref.kind] === false)
      return (
        <GenericResourceCard
          resource={ref}
          reason="disabled"
          onEnable={() => store.setViewKindEnabled(ref.kind, true)}
        />
      );
    const openFile = (file: { path: string }) =>
      store.addViewToResources({ ...WORKBENCH_RESOURCES[2], path: file.path }, index);
    switch (ref?.kind) {
      case "diff":
        return (
          <DiffSurface
            files={files}
            onBringToConversation={bring}
            appearance={appearance}
            navigation={narrow ? "headers" : "rail"}
            onOpenFile={openFile}
          />
        );
      case "git":
        return (
          <>
            <GitWorkbench
              key={git.activeWorkspaceCopyId}
              {...git}
              onOpenCopyWorker={context.openWorker}
              onBringToConversation={bring}
              onBringCommitToConversation={bring}
              onOpenFile={openFile}
            />
            <p
              role="status"
              className="shrink-0 bg-(--ex-surface) px-3 text-xs text-(--ex-text-muted) not-empty:py-1"
            >
              {actionStatus}
            </p>
          </>
        );
      case "file":
        if (ref.path !== NOTES_DOC_PATH) {
          const patch = files.find((f) => f.path === ref.path)?.patch ?? "";
          return (
            <pre className="h-full overflow-auto p-4 text-xs">
              {patch
                .split("\n")
                .slice(4)
                .filter((line) => !line.startsWith("-"))
                .map((line) => line.slice(1))
                .join("\n")}
            </pre>
          );
        }
        return <SpecimenDocTab key={git.activeWorkspaceCopyId} context={context} />;
      case "preview":
        return <SpecimenDocTab key={git.activeWorkspaceCopyId} context={context} />;
      case "terminal":
        return (
          <pre className="overflow-auto p-4 text-xs">
            {
              "$ pnpm test mergeAnnotations\n\n✓ concurrent edits retain both versions\n✓ later clocks supersede earlier revisions\n\n2 passed"
            }
          </pre>
        );
      default:
        return (
          <p className="p-4 text-sm">
            {pick({ zh: "从 + 添加视图", en: "Add a view with +" }, locale)}
          </p>
        );
    }
  }
  function renderPane(pane: ResourcesPaneLayout, index: 0 | 1) {
    const items = groupResourceTabs(pane.views, pane.activeKey, store.registry, translate);
    const activeId = resolveActiveGroupedTabId(items, pane.activeKey);
    const active = items.find((t) => t.id === activeId);
    const selected = pane.views.find((v) => v.identityKey === active?.activeViewKey);
    const zone = index === 0 ? "resources-pane-0-tabs" : "resources-pane-1-tabs";
    const label = (item: (typeof items)[number]) =>
      item.kind === "file-group" || item.viewRefs[0]?.resource.kind === "file"
        ? item.title
        : (pool.find((p) => p.id === item.viewRefs[0]?.resource.kind)?.label ?? item.title);
    return (
      <div
        key={pane.id}
        className={narrow ? "contents" : "relative flex h-full min-h-0 min-w-0 flex-1 flex-col"}
      >
        <ConnectedRightPanel
          tabs={items.map((item) => ({
            ...item,
            title: label(item),
            dockBeforeKey: item.viewRefs[0]?.identityKey,
          }))}
          activeTabId={activeId}
          onActiveTabChange={(id) => {
            const t = items.find((t) => t.id === id);
            if (t) store.activateView("resources", t.activeViewKey, index);
          }}
          onCloseTab={(id) => {
            const t = items.find((t) => t.id === id);
            if (t)
              store.closeView(
                "resources",
                t.viewRefs.map((v) => v.identityKey),
                index,
              );
          }}
          ariaLabel={pick(COPY.resourcePanel, locale)}
          presentation={narrow ? "sheet" : "docked"}
          sheetOpen={!resources.collapsed}
          onSheetOpenChange={(open) => store.setResourcesCollapsed(!open)}
          suppressLayoutAnimation={drag.isDragging}
          tabBarRef={(el) => drag.registerZone(zone, el)}
          dropInsertIndex={dragState?.target?.kind === zone ? dragState.target.insertIndex : null}
          onTabDragStart={(id, event) => {
            const item = items.find((t) => t.id === id);
            const view = item?.viewRefs.find((v) => v.identityKey === item.activeViewKey);
            if (view && item)
              drag.startTabDrag(
                {
                  viewRef: view,
                  title: label(item),
                  icon: item.icon,
                  source: { container: "resources", paneIndex: index },
                  includeFiles: item.kind === "file-group",
                },
                event,
              );
          }}
          onTabContextMenu={(id, event) => {
            const item = items.find((t) => t.id === id);
            const view = item?.viewRefs.find((v) => v.identityKey === item.activeViewKey);
            if (!view) return;
            event.preventDefault();
            setMenu({
              x: event.clientX,
              y: event.clientY,
              trigger: event.currentTarget,
              revision: snapshot.revision,
              actions: getDockMoveActions(
                view,
                { container: "resources", paneIndex: index },
                layout,
                store.registry,
                translate,
              ).filter((a) => a.id !== "move-to-activity"),
            });
          }}
          addableViews={pool.map((p) => ({
            ...p,
            onSelect: () => {
              for (const ref of p.resources) store.addViewToResources(ref, index);
            },
          }))}
          actions={
            narrow ? (
              resources.panes.length === 2 && (
                <button
                  type="button"
                  data-connected="action"
                  onClick={() => setSheetPane(index === 0 ? 1 : 0)}
                >
                  {pick({ zh: "切换面板", en: "Switch pane" }, locale)}
                </button>
              )
            ) : (
              <button
                type="button"
                data-connected="action"
                aria-label={pick({ zh: "专注模式", en: "Focus mode" }, locale)}
                aria-pressed={focused}
                onClick={() => setFocused(!focused)}
              >
                {focused ? <CornersIn /> : <CornersOut />}
              </button>
            )
          }
        >
          <div className="flex h-full min-h-0 flex-col">
            {active?.kind === "file-group" && (
              <TabStrip
                ariaLabel={pick({ zh: "打开的文件", en: "Open files" }, locale)}
                activeId={active.activeViewKey}
                items={active.viewRefs.map((v) => ({
                  id: v.identityKey,
                  label:
                    v.resource.kind === "file" ? v.resource.path.split("/").at(-1)! : v.identityKey,
                  closable: true,
                  ...(v.resource.kind === "file" &&
                    v.resource.path === NOTES_DOC_PATH &&
                    git.fileDraft.aiEditing && {
                      activeWriter: {
                        name: context.directory.profiles.mira?.name ?? "Mira",
                        avatarSrc: context.directory.profiles.mira?.portraitSrc ?? "",
                      },
                    }),
                }))}
                onActivate={(key) => store.activateView("resources", key, index)}
                onClose={(key) => store.closeView("resources", key, index)}
              />
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {content(selected?.resource, index)}
            </div>
          </div>
        </ConnectedRightPanel>
        {!narrow && index === 0 && resources.panes.length === 1 && (
          <>
            <span
              data-dock="split-zone"
              data-side="end"
              ref={(el) => drag.registerZone("resources-split-end", el)}
            />
            <span
              data-dock="split-zone"
              data-side="bottom"
              ref={(el) => drag.registerZone("resources-split-bottom", el)}
            />
          </>
        )}
      </div>
    );
  }
  const toggle = (
    <button
      type="button"
      data-sp="icon-btn"
      data-testid="specimen-workbench-toggle"
      aria-label={pick(resources.collapsed ? COPY.openWorkbench : COPY.closeWorkbench, locale)}
      onClick={() => store.setResourcesCollapsed(!resources.collapsed)}
    >
      <SidebarSimple mirrored />
    </button>
  );
  const chat = context.directory.room ? (
    <RoomConversation context={context} headerAccessory={toggle} />
  ) : (
    <StudyConversation context={context} headerAccessory={toggle} />
  );
  const panes = resources.panes.map((pane, i) => renderPane(pane, i === 0 ? 0 : 1));
  const panel = (
    <div
      className={resources.splitOrientation === "vertical" ? "flex h-full flex-col" : "flex h-full"}
    >
      {panes}
    </div>
  );
  return (
    <div ref={region} className="relative h-full min-w-0">
      {narrow ? (
        <>
          {chat}
          {!resources.collapsed && (panes[sheetPane] ?? panes[0])}
        </>
      ) : focused ? (
        panel
      ) : (
        <Group orientation="horizontal">
          <Panel minSize={420}>{chat}</Panel>
          {!resources.collapsed && (
            <>
              <Separator className="w-1" />
              <Panel minSize={280} defaultSize="54%">
                {panel}
              </Panel>
            </>
          )}
        </Group>
      )}
      <DockGhost
        rect={dragState?.target?.previewRect ?? settlingGhost?.rect ?? null}
        settling={!!settlingGhost}
        settleKey={settlingGhost?.id ?? 0}
      />
      {dragState && (
        <DragChip
          title={dragState.title}
          icon={dragState.icon}
          pointer={dragState.pointer}
          targetKind={dragState.target?.kind ?? null}
        />
      )}
      {menu && (
        <DockContextMenu
          x={menu.x}
          y={menu.y}
          actions={menu.actions}
          onClose={(restore) => {
            setMenu(null);
            if (restore) menu.trigger.focus();
          }}
          onSelect={(command) => {
            store.applyDockCommand(command, menu.revision);
            setMenu(null);
          }}
        />
      )}
    </div>
  );
}
export function ScenePrecisionWorkbench({ context }: { context: SpecimenContext }) {
  if (context.activity.worker)
    return <WorkerDetail context={context} id={context.activity.worker} />;
  const { room, bot, profiles } = context.directory;
  const projectId =
    room?.projectId ?? (bot?.id === "mira" && profiles.mira?.grants.exodus ? "exodus" : null);
  if (projectId === "exodus" && context.fixtures.projects.some((p) => p.id === projectId))
    return <Workbench key={context.directory.activeId} context={context} />;
  return room ? (
    <RoomConversation key={room.id} context={context} />
  ) : (
    <StudyConversation key={context.directory.activeId} context={context} />
  );
}
