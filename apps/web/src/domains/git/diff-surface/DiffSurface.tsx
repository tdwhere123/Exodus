import type { CodeViewDiffItem } from "@pierre/diffs";
import { T, useGT } from "gt-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import { buildFileDiffContentVersion, resolveDiffThemeName } from "~/ui/code/diffRendering";
import { CodeDisplayContext } from "~/ui/code/CodeDisplayContext";
import { cn } from "~/ui/cn";
import { File, GitDiff, SidebarSimple, WarningCircle } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import { StyledDiffCodeView } from "./StyledDiffCodeView";
import { CURSOR_MINIMAL_DIFF_UNSAFE_CSS } from "./diffSurfaceCss";
import { DiffFileHeader, type DiffFileHeaderProps } from "./DiffFileHeader";
import { DiffFileNavRail, DiffFileSwitcher } from "./DiffFileNavRail";
import {
  resolveDiffFileContent,
  type DiffSurfaceAppearance,
  type DiffSurfaceFile,
  type DiffSurfaceProps,
  type DiffSurfaceViewMode,
} from "./diffSurfaceTypes";
import "./diff-surface.css";

interface DiffFileViewportProps {
  readonly file: DiffSurfaceFile;
  readonly appearance: DiffSurfaceAppearance;
  readonly viewMode: DiffSurfaceViewMode;
  readonly wrapLines: boolean;
}

function DiffFileViewport({ file, appearance, viewMode, wrapLines }: DiffFileViewportProps) {
  const resolved = resolveDiffFileContent(file);

  if (resolved.kind === "binary") {
    return (
      <div data-slot="diff-surface-notice" role="status">
        <File size={15} weight="light" aria-hidden="true" />
        <span>
          <T>Binary file changed</T>
        </span>
      </div>
    );
  }

  if (resolved.kind === "empty") {
    return (
      <div data-slot="diff-surface-notice" role="status">
        <span>{resolved.reason ?? <T>No textual changes in this file</T>}</span>
      </div>
    );
  }

  if (resolved.kind === "raw") {
    return (
      <pre data-slot="diff-surface-raw">
        <code>{resolved.text}</code>
      </pre>
    );
  }

  const item: CodeViewDiffItem<undefined> = {
    id: file.id,
    type: "diff",
    fileDiff: resolved.fileDiff,
    version: buildFileDiffContentVersion(resolved.fileDiff),
  };

  return (
    <div data-slot="diff-surface-code">
      <StyledDiffCodeView
        items={[item]}
        unsafeCSSExtra={CURSOR_MINIMAL_DIFF_UNSAFE_CSS}
        options={{
          theme: resolveDiffThemeName(appearance),
          themeType: appearance,
          diffStyle: viewMode,
          overflow: wrapLines ? "wrap" : "scroll",
          disableFileHeader: true,
          diffIndicators: "bars",
          lineDiffType: "word",
          hunkSeparators: "line-info-basic",
        }}
      />
    </div>
  );
}

function DiffSurfaceState({
  loading,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
}: DiffSurfaceProps) {
  if (loading) {
    return (
      <>
        <div data-slot="diff-surface-skeleton-header">
          <span data-slot="diff-skeleton-bar" data-width="md" />
          <span data-slot="diff-skeleton-bar" data-width="xs" />
        </div>
        <div data-slot="diff-surface-skeleton-lines">
          <span data-slot="diff-skeleton-bar" data-width="lg" />
          <span data-slot="diff-skeleton-bar" data-width="md" />
          <span data-slot="diff-skeleton-bar" data-width="xl" />
          <span data-slot="diff-skeleton-bar" data-width="sm" />
          <span data-slot="diff-skeleton-bar" data-width="lg" />
        </div>
      </>
    );
  }
  return (
    <div data-slot="diff-surface-empty">
      {error ? (
        <WarningCircle size={20} weight="light" aria-hidden="true" data-slot="diff-error-icon" />
      ) : (
        <GitDiff size={22} weight="light" aria-hidden="true" />
      )}
      <p data-slot="diff-surface-empty-title">
        {error ? <T>Unable to load diff</T> : (emptyTitle ?? <T>No changes to display</T>)}
      </p>
      {(error || emptyDescription) && (
        <p data-slot="diff-surface-empty-desc">{error || emptyDescription}</p>
      )}
      {error && onRetry && (
        <Button size="xs" variant="secondary" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      )}
    </div>
  );
}

function useDiffPreferences(props: DiffSurfaceProps) {
  const [mode, setMode] = useState(props.defaultViewMode);
  const { wordWrap, diffLayout, diffColorScheme } = useContext(CodeDisplayContext);
  const [wrap, setWrap] = useState(props.defaultWrapLines);
  const viewMode: DiffSurfaceViewMode =
    props.viewMode ?? mode ?? (diffLayout === "split" ? "split" : "unified");
  return {
    viewMode,
    wrapLines: props.wrapLines ?? wrap ?? wordWrap,
    diffColorScheme,
    onViewModeChange(next: DiffSurfaceViewMode) {
      if (props.viewMode === undefined) setMode(next);
      props.onViewModeChange?.(next);
    },
    onWrapLinesChange(next: boolean) {
      if (props.wrapLines === undefined) setWrap(next);
      props.onWrapLinesChange?.(next);
    },
  };
}

export function DiffSurface(props: DiffSurfaceProps) {
  const gt = useGT();
  const { theme, attachTheme } = useSurfaceTheme();
  const navigation = props.navigation ?? "none";
  const state = props.loading
    ? "loading"
    : props.error
      ? "error"
      : props.files.length
        ? undefined
        : "empty";
  const preferences = useDiffPreferences(props);
  const fileNavigation = useDiffNavigation(props);
  return (
    <div
      ref={attachTheme}
      data-slot="diff-surface"
      data-diff-colors={preferences.diffColorScheme}
      data-navigation={navigation}
      className={cn(props.className)}
      data-state={state}
      role={state === "error" ? "alert" : undefined}
      aria-busy={props.loading || undefined}
      aria-label={props.loading ? gt("Loading diff") : undefined}
    >
      {state ? (
        <DiffSurfaceState {...props} />
      ) : (
        <DiffFiles
          props={props}
          appearance={props.appearance ?? theme.appearance}
          preferences={preferences}
          fileNavigation={fileNavigation}
        />
      )}
    </div>
  );
}

function DiffFiles({
  props,
  appearance,
  preferences,
  fileNavigation,
}: {
  props: DiffSurfaceProps;
  appearance: DiffSurfaceAppearance;
  preferences: ReturnType<typeof useDiffPreferences>;
  fileNavigation: ReturnType<typeof useDiffNavigation>;
}) {
  const gt = useGT();
  const navigation = props.navigation ?? "none";
  const {
    activeFile,
    railCollapsed,
    railToggle,
    toggleRail,
    selectFile,
    isFileCollapsed,
    toggleFile,
  } = fileNavigation;
  function renderFile(file: DiffSurfaceFile, index: number, leadingSlot?: ReactNode) {
    return (
      <DiffFilePanel
        file={file}
        appearance={appearance}
        {...preferences}
        leadingSlot={leadingSlot}
        collapsible={navigation === "headers"}
        collapsed={navigation === "headers" && isFileCollapsed(file.id, index)}
        onToggleCollapsed={() => toggleFile(file.id, index)}
        actionsSlot={props.renderFileActions?.(file)}
        fileReferenceMenuLabel={props.fileReferenceMenuLabel}
        onBringToConversation={props.onBringToConversation}
        onCopyPath={props.onCopyPath}
        onOpenFile={props.onOpenFile}
      />
    );
  }
  return navigation === "headers" ? (
    <div data-slot="diff-surface-stack">
      {props.files.map((file, index) => (
        <section key={file.id} data-slot="diff-surface-section">
          {renderFile(file, index)}
        </section>
      ))}
    </div>
  ) : (
    <>
      {navigation === "rail" && !railCollapsed && (
        <DiffFileNavRail
          files={props.files}
          selectedFileId={activeFile?.id ?? null}
          toggleRef={railToggle}
          onCollapseRail={toggleRail}
          onSelectFile={selectFile}
        />
      )}
      {activeFile && (
        <div data-slot="diff-surface-pane">
          {renderFile(
            activeFile,
            0,
            navigation === "rail" && (
              <>
                {props.files.length > 1 && (
                  <DiffFileSwitcher
                    files={props.files}
                    selectedFileId={activeFile.id}
                    onSelectFile={selectFile}
                  />
                )}
                {railCollapsed && (
                  <button
                    ref={railToggle}
                    type="button"
                    data-slot="diff-rail-toggle"
                    aria-label={gt("Show file tree")}
                    onClick={toggleRail}
                  >
                    <SidebarSimple size={13} aria-hidden="true" />
                  </button>
                )}
              </>
            ),
          )}
        </div>
      )}
    </>
  );
}

function DiffFilePanel({
  appearance,
  ...header
}: DiffFileHeaderProps & { appearance: DiffSurfaceAppearance }) {
  return (
    <>
      <DiffFileHeader {...header} />
      {!header.collapsed && (
        <DiffFileViewport
          file={header.file}
          appearance={appearance}
          viewMode={header.viewMode}
          wrapLines={header.wrapLines}
        />
      )}
    </>
  );
}

const MAX_INITIAL_EXPANDED_HEADER_FILES = 3;

function useDiffNavigation(props: DiffSurfaceProps) {
  const [internalSelected, setSelected] = useState(
    props.defaultSelectedFileId ?? props.files[0]?.id ?? null,
  );
  const selectedId = props.selectedFileId === undefined ? internalSelected : props.selectedFileId;
  const activeFile = props.files.find((file) => file.id === selectedId) ?? props.files[0];
  const [collapseOverrides, setCollapseOverrides] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [railCollapsed, setRailCollapsed] = useState(false);
  const restoreRailFocus = useRef(false);
  const railToggle = (button: HTMLButtonElement | null) => {
    if (button && restoreRailFocus.current) {
      button.focus();
      restoreRailFocus.current = false;
    }
  };
  const toggleRail = () => {
    restoreRailFocus.current = true;
    setRailCollapsed(!railCollapsed);
  };
  function selectFile(id: string) {
    if (props.selectedFileId === undefined) setSelected(id);
    props.onSelectFile?.(id);
  }
  function isFileCollapsed(id: string, index: number): boolean {
    const override = collapseOverrides.get(id);
    if (override !== undefined) return override;
    return index >= MAX_INITIAL_EXPANDED_HEADER_FILES && id !== activeFile?.id;
  }
  function toggleFile(id: string, index: number) {
    const collapsed = isFileCollapsed(id, index);
    setCollapseOverrides((current) => {
      const next = new Map(current);
      next.set(id, !collapsed);
      return next;
    });
  }
  return {
    activeFile,
    railCollapsed,
    railToggle,
    toggleRail,
    selectFile,
    isFileCollapsed,
    toggleFile,
  };
}
