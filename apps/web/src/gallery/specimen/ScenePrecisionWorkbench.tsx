import { RunId } from "@exodus/contracts/protocol/identity";
import { motion } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";

import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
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
  ArrowUp,
  BookOpen,
  CheckCircle,
  CornersIn,
  CornersOut,
  FileText,
  GitBranch,
  GitCommit,
  GitDiff,
  Lock,
  SidebarSimple,
  WarningCircle,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

import { FirstMeeting } from "./SceneEmptyOptionC";
import { StudyConversation } from "./SceneStudyChat";
import { SpecimenShell } from "./SpecimenShell";
import { COPY, pick, type SpecimenContext } from "./specimenData";
import {
  CHANGED_FILES,
  CHANGED_TOTALS,
  GIT_BRANCH,
  type GitFileRow,
  MERGE_FILE_LINES,
  MERGE_FILE_PATH,
  RECENT_COMMITS,
  STAGED_FILES,
  WORKBENCH_COPY,
  WORKBENCH_PATCH,
  WORKING_FILES,
} from "./workbenchData";

// The conversation keeps a 420px reading floor beside a 280px panel before the panel turns into a sheet.
const CONVERSATION_FLOOR = 420;
const PANEL_FLOOR = 280;
const SPATIAL = { duration: 0.24, ease: [0.32, 0.72, 0, 1] } as const;
const RUN_ID = RunId.make("specimen-run");

const parsedPatch = getRenderablePatch(WORKBENCH_PATCH, "specimen-workbench");
const patchFiles = parsedPatch?.kind === "files" ? parsedPatch.files : [];
const diffEntries = buildFileDiffEntries(patchFiles);

type TabId = "diff" | "git" | "file" | "notes";
type Locale = SpecimenContext["locale"];

function DiffTab({ context }: { readonly context: SpecimenContext }) {
  const { appearance, locale } = context;
  const [collapsed, setCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const [treeExpanded, setTreeExpanded] = useState(true);
  const content: DiffPanelContent = {
    kind: "diff",
    codeView: {
      codeViewKey: `specimen-diff-${appearance}`,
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
        diffStyle: "unified",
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
          key={appearance}
          scope={<span data-sp="diff-scope">{pick(WORKBENCH_COPY.workingChanges, locale)}</span>}
          displayControls={<DiffStatLabel additions={34} deletions={4} />}
          content={content}
        />
      </div>
    </div>
  );
}

function GitFiles({
  title,
  files,
  appearance,
}: {
  readonly title: string;
  readonly files: readonly GitFileRow[];
  readonly appearance: SpecimenContext["appearance"];
}) {
  return (
    <section data-sp="git-section">
      <h3>
        {title}
        <span data-sp="git-count">{files.length}</span>
      </h3>
      <ul>
        {files.map((file) => {
          const slash = file.path.lastIndexOf("/");
          return (
            <li key={file.path} data-sp="git-row">
              <WorkspaceEntryIcon path={file.path} theme={appearance} />
              <span data-sp="git-name">{file.path.slice(slash + 1)}</span>
              <span data-sp="git-dir">{file.path.slice(0, slash)}</span>
              <DiffStatLabel additions={file.additions} deletions={file.deletions} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function GitTab({ context }: { readonly context: SpecimenContext }) {
  const { appearance, locale } = context;
  return (
    <div data-sp="git">
      <section data-sp="git-commit">
        <textarea
          rows={2}
          defaultValue={pick(WORKBENCH_COPY.commitDraft, locale)}
          aria-label={pick(WORKBENCH_COPY.commitPlaceholder, locale)}
        />
        <div data-sp="git-commit-row">
          <span data-sp="git-branch">
            <GitBranch aria-hidden size={13} />
            {GIT_BRANCH}
          </span>
          <Button size="xs">{pick(WORKBENCH_COPY.commit, locale)}</Button>
        </div>
      </section>
      <GitFiles
        title={pick(WORKBENCH_COPY.staged, locale)}
        files={STAGED_FILES}
        appearance={appearance}
      />
      <GitFiles
        title={pick(WORKBENCH_COPY.unstaged, locale)}
        files={WORKING_FILES}
        appearance={appearance}
      />
      <section data-sp="git-section">
        <h3>{pick(WORKBENCH_COPY.branchAndCommits, locale)}</h3>
        <p data-sp="git-unpushed">
          <ArrowUp aria-hidden size={12} weight="bold" />
          {pick(WORKBENCH_COPY.unpushed, locale)}
        </p>
        <ol data-sp="git-commits">
          {RECENT_COMMITS.map((commit) => (
            <li key={commit.hash} data-unpushed={commit.unpushed || undefined}>
              <GitCommit aria-hidden size={13} weight="light" />
              <code>{commit.hash}</code>
              <span data-sp="git-subject">{pick(commit.subject, locale)}</span>
              <span data-sp="git-age">{pick(commit.age, locale)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

type Resolution = "conflict" | "kept" | "reloaded";

function FileTab({
  context,
  onCompareDiff,
}: {
  readonly context: SpecimenContext;
  readonly onCompareDiff: () => void;
}) {
  const { appearance, locale } = context;
  const [locked, setLocked] = useState(true);
  const [resolution, setResolution] = useState<Resolution>("conflict");
  return (
    <div data-sp="file">
      <div data-sp="file-head">
        <WorkspaceEntryIcon path={MERGE_FILE_PATH} theme={appearance} />
        <code>{MERGE_FILE_PATH}</code>
      </div>
      {locked ? (
        <div data-sp="file-lock" role="status">
          <Lock aria-hidden size={14} weight="duotone" />
          <span>{pick(WORKBENCH_COPY.writerLock, locale)}</span>
          <Button size="xs" variant="ghost" onClick={() => setLocked(false)}>
            {pick(WORKBENCH_COPY.unlock, locale)}
          </Button>
          <Button size="xs" variant="ghost-destructive">
            {pick(WORKBENCH_COPY.stopRun, locale)}
          </Button>
        </div>
      ) : null}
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
      <ol data-sp="code" data-readonly={locked || undefined}>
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
    file: {
      id: "file",
      title: pick(WORKBENCH_COPY.fileTab, locale),
      icon: FileText,
      closable: true,
    },
    notes: {
      id: "notes",
      title: pick(WORKBENCH_COPY.previewTab, locale),
      icon: BookOpen,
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
  const [openTabs, setOpenTabs] = useState<readonly TabId[]>(["diff", "git", "file", "notes"]);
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
  const renderTab = (): ReactNode => {
    if (activeTab === "git") return <GitTab context={context} />;
    if (activeTab === "file")
      return <FileTab context={context} onCompareDiff={() => setActiveTab("diff")} />;
    if (activeTab === "notes") {
      return (
        <div data-sp="notes">
          <ChatMarkdown
            text={pick(WORKBENCH_COPY.notesBody, locale)}
            cwd={undefined}
            theme={context.appearance}
          />
        </div>
      );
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
    >
      {focusMode ? (
        <div data-sp="focus-placeholder">{pick(WORKBENCH_COPY.focusMode, locale)}</div>
      ) : (
        renderTab()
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
            <button
              type="button"
              data-sp="icon-btn"
              aria-label={pick(WORKBENCH_COPY.exitFocus, locale)}
              onClick={() => setFocusMode(false)}
            >
              <CornersIn aria-hidden size={15} />
            </button>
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
