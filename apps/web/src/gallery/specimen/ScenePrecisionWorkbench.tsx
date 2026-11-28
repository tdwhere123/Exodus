import { RunId } from "@exodus/contracts/protocol/identity";
import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { DiffPanel } from "~/domains/git/core/DiffPanel";
import type { DiffPanelContent } from "~/domains/git/core/diffPanelProps";
import { ChangedFilesCard } from "~/domains/git/core/diff/ChangedFilesTree";
import { DiffStatLabel } from "~/domains/git/core/diff/DiffStatLabel";
import {
  buildFileDiffEntries,
  getRenderablePatch,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { observeResize } from "~/lib/observeResize";
import {
  type ConnectedPanelTab,
  ConnectedRightPanel,
} from "~/space/connected-panel/ConnectedRightPanel";
import {
  BookOpen,
  CheckCircle,
  CornersIn,
  CornersOut,
  FileText,
  GitBranch,
  GitDiff,
  SidebarSimple,
  WarningCircle,
} from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";

import { FirstMeeting } from "./SceneEmptyOptionC";
import { StudyConversation } from "./SceneStudyChat";
import { SpecimenShell } from "./SpecimenShell";
import { COPY, pick, type SpecimenContext } from "./specimenData";
import { SpecimenDocTab, WorkbenchFileBreadcrumb } from "./workbench/SpecimenDocTab";
import { SpecimenGitTab } from "./workbench/SpecimenGitTab";
import {
  CHANGED_FILES,
  CHANGED_TOTALS,
  MERGE_FILE_LINES,
  MERGE_FILE_PATH,
  WORKBENCH_COPY,
  WORKBENCH_PATCH,
} from "./workbenchData";

// The conversation keeps a 420px reading floor beside a 280px panel before the panel turns into a sheet.
const CONVERSATION_FLOOR = 420;
const PANEL_FLOOR = 280;
const SPATIAL = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;
const TAB_CONTENT_TRANSITION = { duration: 0.16, ease: [0.22, 0.61, 0.36, 1] } as const;
const RUN_ID = RunId.make("specimen-run");

const parsedPatch = getRenderablePatch(WORKBENCH_PATCH, "specimen-workbench");
const patchFiles = parsedPatch?.kind === "files" ? parsedPatch.files : [];
const diffEntries = buildFileDiffEntries(patchFiles);

type TabId = "diff" | "git" | "notes" | "file";
type Locale = SpecimenContext["locale"];

function DiffTab({ context }: { readonly context: SpecimenContext }) {
  const { appearance, locale } = context;
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const [treeExpanded, setTreeExpanded] = useState(true);
  const [diffStyle, setDiffStyle] = useState<"unified" | "split">("unified");
  const content: DiffPanelContent = {
    kind: "diff",
    codeView: {
      codeViewKey: `specimen-diff-${appearance}-${diffStyle}`,
      sectionId: "specimen-diff",
      sectionTitle: pick(WORKBENCH_COPY.workingChanges, locale),
      className: "h-full min-h-0 overflow-auto",
      files: diffEntries.map((file) => ({
        ...file,
        filePath: resolveFileDiffPath(file.fileDiff),
        collapsed: collapsed[file.fileKey] ?? false,
      })),
      pendingFiles: [],
      options: {
        diffStyle,
        theme: resolveDiffThemeName(appearance),
        themeType: appearance,
      },
      renderHeaderFilenameSuffix: () => null,
      renderHeaderPrefix: () => null,
      onFileCollapsedChange: (fileKey, value) => setCollapsed({ ...collapsed, [fileKey]: value }),
    },
  };
  return (
    <div data-sp="diff-tab">
      <div data-sp="diff-files">
        <ChangedFilesCard
          runId={RUN_ID}
          files={CHANGED_FILES}
          totals={CHANGED_TOTALS}
          allDirectoriesExpanded={treeExpanded}
          resolvedTheme={appearance}
          onToggleAllDirectories={() => setTreeExpanded(!treeExpanded)}
          onOpenTurnDiff={() => {}}
        />
      </div>
      <div data-sp="diff-body">
        <DiffPanel
          key={`${appearance}-${diffStyle}`}
          scope={<span data-sp="diff-scope">{pick(WORKBENCH_COPY.workingChanges, locale)}</span>}
          displayControls={
            <div data-sp="diff-toolbar">
              <DiffStatLabel additions={34} deletions={4} layout="inline" />
              <div data-sp="segmented">
                <button
                  type="button"
                  aria-pressed={diffStyle === "unified"}
                  onClick={() => setDiffStyle("unified")}
                >
                  {pick({ zh: "单栏", en: "Unified" }, locale)}
                </button>
                <button
                  type="button"
                  aria-pressed={diffStyle === "split"}
                  onClick={() => setDiffStyle("split")}
                >
                  {pick({ zh: "分栏", en: "Split" }, locale)}
                </button>
              </div>
            </div>
          }
          content={content}
        />
      </div>
    </div>
  );
}

type Resolution = "conflict" | "kept" | "reloaded";

function CodeFileTab({
  context,
  onCompareDiff,
}: {
  readonly context: SpecimenContext;
  readonly onCompareDiff: () => void;
}) {
  const { appearance, locale } = context;
  const [resolution, setResolution] = useState<Resolution>("conflict");
  return (
    <div data-sp="file">
      <div data-sp="file-head">
        <WorkbenchFileBreadcrumb path={MERGE_FILE_PATH} appearance={appearance} />
      </div>
      {resolution === "conflict" ? (
        <div data-sp="file-conflict" role="status">
          <WarningCircle aria-hidden size={14} weight="duotone" />
          <span>{pick(WORKBENCH_COPY.diskChanged, locale)}</span>
          <div data-sp="file-conflict-actions">
            <Button size="xs" variant="outline" onClick={() => setResolution("kept")}>
              {pick(WORKBENCH_COPY.keepMine, locale)}
            </Button>
            <Button size="xs" variant="outline" onClick={() => setResolution("reloaded")}>
              {pick(WORKBENCH_COPY.reloadDisk, locale)}
            </Button>
            <Button size="xs" variant="ghost" onClick={onCompareDiff}>
              {pick(WORKBENCH_COPY.compareDiff, locale)}
            </Button>
          </div>
        </div>
      ) : (
        <div data-sp="file-resolved" role="status">
          <CheckCircle aria-hidden size={14} weight="duotone" />
          {pick(resolution === "kept" ? WORKBENCH_COPY.keptMine : WORKBENCH_COPY.reloaded, locale)}
        </div>
      )}
      <ol data-sp="code">
        {MERGE_FILE_LINES.map((line, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- source lines are positional
          <li key={index}>
            <code>{line || " "}</code>
          </li>
        ))}
      </ol>
    </div>
  );
}

function tabsFor(locale: Locale, open: readonly TabId[]): ConnectedPanelTab[] {
  const all: Record<TabId, ConnectedPanelTab> = {
    diff: { id: "diff", title: pick(WORKBENCH_COPY.diffTab, locale), icon: GitDiff },
    git: { id: "git", title: pick(WORKBENCH_COPY.gitTab, locale), icon: GitBranch },
    notes: {
      id: "notes",
      title: "sync-notes.md",
      icon: BookOpen,
      closable: true,
    },
    file: {
      id: "file",
      title: pick(WORKBENCH_COPY.fileTab, locale),
      icon: FileText,
      closable: true,
    },
  };
  return open.map((id) => all[id]);
}

function Workbench({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [panelOpen, setPanelOpen] = useState(true);
  const [resizing, setResizing] = useState(false);
  const [openTabs, setOpenTabs] = useState<readonly TabId[]>(["diff", "git", "notes", "file"]);
  const [activeTab, setActiveTab] = useState<TabId>("diff");
  const [focusMode, setFocusMode] = useState(false);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors the workbench width that decides docked panel versus bottom sheet
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setWidth(host.clientWidth);
    return observeResize(host, () => setWidth(host.clientWidth));
  }, []);

  const narrow = width !== null && width < CONVERSATION_FLOOR + PANEL_FLOOR + 24;
  const tabs = tabsFor(locale, openTabs);
  const activeTitle = tabs.find(({ id }) => id === activeTab)?.title ?? "";
  const openFileFromGit = (path: string) => {
    const target: TabId = path.endsWith(".md") ? "notes" : "diff";
    if (!openTabs.includes(target)) setOpenTabs([...openTabs, target]);
    setActiveTab(target);
  };

  const renderTab = (): ReactNode => {
    if (activeTab === "git") {
      return <SpecimenGitTab context={context} onOpenFile={openFileFromGit} />;
    }
    if (activeTab === "notes") {
      return <SpecimenDocTab context={context} onViewChanges={() => setActiveTab("diff")} />;
    }
    if (activeTab === "file") {
      return <CodeFileTab context={context} onCompareDiff={() => setActiveTab("diff")} />;
    }
    return <DiffTab context={context} />;
  };

  const closeTab = (tabId: string) => {
    const next = openTabs.filter((id) => id !== tabId);
    setOpenTabs(next);
    if (tabId === activeTab) setActiveTab(next.at(-1) ?? "diff");
  };

  const panel = (
    <ConnectedRightPanel
      tabs={tabs}
      activeTabId={activeTab}
      onActiveTabChange={(tabId) => setActiveTab(tabId as TabId)}
      onCloseTab={closeTab}
      ariaLabel={pick(COPY.resourcePanel, locale)}
      suppressLayoutAnimation={resizing}
      presentation={narrow ? "sheet" : "docked"}
      sheetOpen={panelOpen}
      onSheetOpenChange={setPanelOpen}
      actions={
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                data-connected="action"
                aria-label={pick(WORKBENCH_COPY.focusMode, locale)}
                aria-pressed={focusMode}
                onClick={() => setFocusMode(true)}
              >
                <CornersOut aria-hidden size={14} />
              </button>
            }
          />
          <TooltipPopup side="bottom" sideOffset={6}>
            {pick(WORKBENCH_COPY.focusMode, locale)}
          </TooltipPopup>
        </Tooltip>
      }
    >
      {focusMode ? (
        <div data-sp="focus-placeholder">{pick(WORKBENCH_COPY.focusMode, locale)}</div>
      ) : (
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeTab}
            data-sp="tab-pane"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={TAB_CONTENT_TRANSITION}
          >
            {renderTab()}
          </motion.div>
        </AnimatePresence>
      )}
    </ConnectedRightPanel>
  );

  const conversation = (
    <StudyConversation
      context={context}
      headerAccessory={
        <>
          <span data-sp="project-pill">
            <GitBranch aria-hidden size={12} />
            exodus-web
          </span>
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-sp="icon-btn workbench-toggle"
                  aria-label={pick(panelOpen ? COPY.closeWorkbench : COPY.openWorkbench, locale)}
                  aria-pressed={panelOpen}
                  data-testid="specimen-workbench-toggle"
                  onClick={() => setPanelOpen(!panelOpen)}
                >
                  <SidebarSimple aria-hidden size={15} mirrored />
                </button>
              }
            />
            <TooltipPopup side="bottom" sideOffset={6}>
              {pick(panelOpen ? COPY.closeWorkbench : COPY.openWorkbench, locale)}
            </TooltipPopup>
          </Tooltip>
        </>
      }
    />
  );

  const startResize = () => {
    setResizing(true);
    window.addEventListener("pointerup", () => setResizing(false), { once: true });
  };

  return (
    <div ref={hostRef} data-sp="fill" data-presentation={narrow ? "sheet" : "docked"}>
      {narrow ? (
        <>
          {conversation}
          {panel}
        </>
      ) : (
        <Group orientation="horizontal" data-sp="split" onLayoutChanged={() => setResizing(false)}>
          <Panel id="conversation" minSize={CONVERSATION_FLOOR}>
            {conversation}
          </Panel>
          {panelOpen ? (
            <>
              <Separator
                data-sp="split-handle"
                data-resizing={resizing || undefined}
                onPointerDown={startResize}
                onKeyDown={() => setResizing(true)}
              />
              <Panel id="resources" defaultSize="52%" minSize={PANEL_FLOOR}>
                <motion.div
                  data-sp="panel-enter"
                  initial={{ opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={SPATIAL}
                >
                  {panel}
                </motion.div>
              </Panel>
            </>
          ) : null}
        </Group>
      )}
      {focusMode ? (
        <motion.div
          role="dialog"
          aria-label={pick(WORKBENCH_COPY.focusMode, locale)}
          data-sp="focus-layer"
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={SPATIAL}
          onKeyDown={(event) => {
            if (event.key === "Escape") setFocusMode(false);
          }}
        >
          <header>
            <span>
              {pick(WORKBENCH_COPY.focusMode, locale)} · {activeTitle}
            </span>
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-sp="icon-btn"
                    aria-label={pick(WORKBENCH_COPY.exitFocus, locale)}
                    onClick={() => setFocusMode(false)}
                  >
                    <CornersIn aria-hidden size={15} />
                  </button>
                }
              />
              <TooltipPopup side="bottom" sideOffset={6}>
                {pick(WORKBENCH_COPY.exitFocus, locale)}
              </TooltipPopup>
            </Tooltip>
          </header>
          <div data-sp="focus-body">{renderTab()}</div>
        </motion.div>
      ) : null}
    </div>
  );
}

export function ScenePrecisionWorkbench({ context }: { readonly context: SpecimenContext }) {
  const [contactId, setContactId] = useState<NeighborAvatarId>("mira");
  return (
    <SpecimenShell context={context} contactId={contactId} onContactChange={setContactId}>
      {contactId === "mira" ? (
        <Workbench context={context} />
      ) : (
        <FirstMeeting context={context} neighborId={contactId} onNeighborChange={setContactId} />
      )}
    </SpecimenShell>
  );
}
