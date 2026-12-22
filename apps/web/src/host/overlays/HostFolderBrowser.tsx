import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { filesystemEnvironment } from "~/environments/workspace/filesystem";
import { cn } from "~/ui/cn";
import { ArrowUp, CaretRight, Eye, EyeSlash, FolderOpen, FolderSimple, House } from "~/ui/icons";

const NO_BROWSE_RESULT = Atom.make(AsyncResult.initial<never, never>(false));
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;

function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PREFIX.test(value);
}

function toBrowseQuery(target: string): string {
  const trimmed = target.trim();
  if (trimmed.length === 0 || trimmed === "~") return "~";
  if (/[\\/]$/.test(trimmed)) return trimmed;
  return isWindowsPath(trimmed) ? `${trimmed}\\` : `${trimmed}/`;
}

function stripTrailingSeparator(dir: string): string {
  if (dir === "/" || /^[A-Za-z]:\\?$/.test(dir)) {
    return /^[A-Za-z]:$/.test(dir) ? `${dir}\\` : dir;
  }
  return dir.replace(/[\\/]+$/, "");
}

function parentDirectory(dir: string): string | null {
  const clean = stripTrailingSeparator(dir);
  if (clean === "/" || /^[A-Za-z]:\\$/.test(clean)) return null;
  if (isWindowsPath(clean)) {
    const idx = clean.lastIndexOf("\\");
    if (idx <= 2) return `${clean.slice(0, 2)}\\`;
    return clean.slice(0, idx);
  }
  const idx = clean.lastIndexOf("/");
  if (idx <= 0) return "/";
  return clean.slice(0, idx);
}

interface BreadcrumbSegment {
  readonly label: string;
  readonly fullPath: string;
}

function pathBreadcrumbs(dir: string): ReadonlyArray<BreadcrumbSegment> {
  const clean = stripTrailingSeparator(dir);
  if (isWindowsPath(clean)) {
    const parts = clean.split("\\").filter(Boolean);
    const segments: BreadcrumbSegment[] = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const fullPath = i === 0 ? `${part}\\` : parts.slice(0, i + 1).join("\\");
      segments.push({ label: part, fullPath });
    }
    return segments;
  }
  const parts = clean.split("/").filter(Boolean);
  const segments: BreadcrumbSegment[] = [{ label: "/", fullPath: "/" }];
  for (let i = 0; i < parts.length; i++) {
    segments.push({
      label: parts[i]!,
      fullPath: `/${parts.slice(0, i + 1).join("/")}`,
    });
  }
  return segments;
}

function FolderBrowserToolbar({
  currentDir,
  canGoUp,
  showHidden,
  disabled,
  onHome,
  onUp,
  onToggleHidden,
  onNavigate,
}: {
  readonly currentDir: string | null;
  readonly canGoUp: boolean;
  readonly showHidden: boolean;
  readonly disabled: boolean;
  readonly onHome: () => void;
  readonly onUp: () => void;
  readonly onToggleHidden: () => void;
  readonly onNavigate: (path: string) => void;
}) {
  const gt = useGT();
  const crumbs = currentDir ? pathBreadcrumbs(currentDir) : [];

  return (
    <div className="flex items-center gap-1 border-b border-(--ex-border) px-2 py-1.5">
      <button
        type="button"
        disabled={disabled}
        aria-label={gt("Home folder")}
        onClick={onHome}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--ex-radius-control) border-0 bg-transparent text-(color:--ex-text-muted) transition-colors hover:bg-(--ex-surface) hover:text-(color:--ex-text) focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-45"
      >
        <House size={14} aria-hidden="true" />
      </button>
      <button
        type="button"
        disabled={disabled || !canGoUp}
        aria-label={gt("Parent folder")}
        onClick={onUp}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--ex-radius-control) border-0 bg-transparent text-(color:--ex-text-muted) transition-colors hover:bg-(--ex-surface) hover:text-(color:--ex-text) focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-45"
      >
        <ArrowUp size={14} aria-hidden="true" />
      </button>
      <nav
        aria-label={gt("Current folder")}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-xs [scrollbar-width:none]"
      >
        {crumbs.length > 0 ? (
          crumbs.map((crumb, index) => {
            const isLast = index === crumbs.length - 1;
            return (
              <span key={crumb.fullPath} className="inline-flex shrink-0 items-center gap-0.5">
                {index > 0 ? (
                  <span className="inline-flex text-(color:--ex-text-muted) opacity-55">
                    <CaretRight size={10} aria-hidden="true" />
                  </span>
                ) : null}
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onNavigate(crumb.fullPath)}
                  className={cn(
                    "cursor-pointer rounded-(--ex-radius-control) border-0 bg-transparent px-1.5 py-0.5 text-xs transition-colors hover:bg-(--ex-surface) hover:text-(color:--ex-text) focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none",
                    isLast ? "font-medium text-(color:--ex-text)" : "text-(color:--ex-text-muted)",
                  )}
                >
                  {crumb.label}
                </button>
              </span>
            );
          })
        ) : (
          <span className="px-1.5 text-(color:--ex-text-muted)">~</span>
        )}
      </nav>
      <button
        type="button"
        disabled={disabled}
        aria-pressed={showHidden}
        aria-label={showHidden ? gt("Hide hidden folders") : gt("Show hidden folders")}
        onClick={onToggleHidden}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--ex-radius-control) border-0 transition-colors focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-45",
          showHidden
            ? "bg-(--ex-surface) text-(color:--ex-text)"
            : "bg-transparent text-(color:--ex-text-muted) hover:bg-(--ex-surface) hover:text-(color:--ex-text)",
        )}
      >
        {showHidden ? (
          <Eye size={14} aria-hidden="true" />
        ) : (
          <EyeSlash size={14} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

interface FolderEntry {
  readonly name: string;
  readonly fullPath: string;
}

function FolderListBody({
  status,
  entries,
  hasFilter,
  normalizedSelected,
  disabled,
  onSelect,
}: {
  readonly status: "Initial" | "Failure" | "Success";
  readonly entries: ReadonlyArray<FolderEntry>;
  readonly hasFilter: boolean;
  readonly normalizedSelected: string;
  readonly disabled: boolean;
  readonly onSelect: (fullPath: string) => void;
}) {
  const gt = useGT();
  return (
    <div
      role="list"
      aria-label={gt("Folders")}
      className="flex max-h-52 min-h-28 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5 [scrollbar-width:thin]"
    >
      {status === "Initial" ? (
        <p className="px-2 py-6 text-center text-xs text-(color:--ex-text-muted)">
          <T>Loading folders…</T>
        </p>
      ) : status === "Failure" ? (
        <p className="px-2 py-6 text-center text-xs text-(color:--ex-text-muted)">
          <T>Folder browsing is unavailable right now. Enter a folder path above.</T>
        </p>
      ) : entries.length === 0 ? (
        <p className="px-2 py-6 text-center text-xs text-(color:--ex-text-muted)">
          {hasFilter ? <T>No matching folders.</T> : <T>No subfolders here.</T>}
        </p>
      ) : (
        entries.map((entry) => {
          const isSelected = normalizedSelected === stripTrailingSeparator(entry.fullPath);
          return (
            <div key={entry.fullPath} role="listitem">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelect(entry.fullPath)}
                className={cn(
                  "flex w-full cursor-pointer items-center gap-2 rounded-(--ex-radius-row) border-0 px-2.5 py-1.5 text-start text-sm transition-colors focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-50",
                  isSelected
                    ? "bg-(--ex-selected-fill) font-medium text-(color:--ex-text)"
                    : "bg-transparent text-(color:--ex-text) hover:bg-(--ex-surface)",
                )}
              >
                <span
                  className={cn(
                    "inline-flex shrink-0",
                    isSelected ? "text-(color:--ex-accent)" : "text-(color:--ex-text-muted)",
                  )}
                >
                  {isSelected ? (
                    <FolderOpen size={15} aria-hidden="true" />
                  ) : (
                    <FolderSimple size={15} aria-hidden="true" />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                <span className="inline-flex shrink-0 text-(color:--ex-text-muted) opacity-55">
                  <CaretRight size={12} aria-hidden="true" />
                </span>
              </button>
            </div>
          );
        })
      )}
    </div>
  );
}

export function HostFolderBrowser({
  environmentId,
  selectedPath,
  disabled,
  onSelectPath,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly selectedPath: string;
  readonly disabled: boolean;
  readonly onSelectPath: (nextPath: string) => void;
}) {
  const gt = useGT();
  const [browseTarget, setBrowseTarget] = useState("~");
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);

  const queryResult = useAtomValue(
    environmentId === null
      ? NO_BROWSE_RESULT
      : filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: toBrowseQuery(browseTarget) },
        }),
  );

  const currentDir =
    queryResult._tag === "Success" ? stripTrailingSeparator(queryResult.value.parentPath) : null;
  const rawEntries = queryResult._tag === "Success" ? queryResult.value.entries : [];
  const visibleEntries = showHidden
    ? rawEntries
    : rawEntries.filter((entry) => !entry.name.startsWith("."));
  const query = filter.trim().toLowerCase();
  const filteredEntries =
    query.length > 0
      ? visibleEntries.filter((entry) => entry.name.toLowerCase().includes(query))
      : visibleEntries;

  const parent = currentDir ? parentDirectory(currentDir) : null;
  const normalizedSelected = selectedPath.trim() ? stripTrailingSeparator(selectedPath.trim()) : "";
  const canSelectCurrent = currentDir !== null && normalizedSelected !== currentDir;

  const navigateAndSelect = (nextDir: string) => {
    const clean = stripTrailingSeparator(nextDir);
    setBrowseTarget(clean);
    setFilter("");
    onSelectPath(clean);
  };

  return (
    <div
      data-slot="host-folder-browser"
      className="flex flex-col overflow-hidden rounded-(--ex-radius-card) border border-(--ex-border) bg-(--ex-well-bg)"
    >
      <FolderBrowserToolbar
        currentDir={currentDir}
        canGoUp={parent !== null}
        showHidden={showHidden}
        disabled={disabled}
        onHome={() => {
          setBrowseTarget("~");
          setFilter("");
        }}
        onUp={() => {
          if (parent !== null) navigateAndSelect(parent);
        }}
        onToggleHidden={() => setShowHidden((current) => !current)}
        onNavigate={navigateAndSelect}
      />

      {visibleEntries.length > 5 || filter.length > 0 ? (
        <div className="border-b border-(--ex-border) px-2 py-1">
          <input
            type="search"
            value={filter}
            disabled={disabled}
            aria-label={gt("Filter folders…")}
            placeholder={gt("Filter folders…")}
            onChange={(event) => setFilter(event.target.value)}
            className="w-full rounded-(--ex-radius-control) border-0 bg-(--ex-surface) px-2 py-1 text-xs text-(color:--ex-text) placeholder:text-(color:--ex-text-muted) focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring)"
          />
        </div>
      ) : null}

      <FolderListBody
        status={queryResult._tag}
        entries={filteredEntries}
        hasFilter={query.length > 0}
        normalizedSelected={normalizedSelected}
        disabled={disabled}
        onSelect={navigateAndSelect}
      />

      {canSelectCurrent ? (
        <div className="flex items-center justify-between gap-2 border-t border-(--ex-border) px-2.5 py-1.5 text-xs">
          <span className="min-w-0 truncate text-(color:--ex-text-muted)">{currentDir}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelectPath(currentDir)}
            className="shrink-0 cursor-pointer rounded-(--ex-radius-control) border-0 bg-(--ex-surface) px-2 py-0.5 text-xs font-medium text-(color:--ex-text) shadow-(--ex-shadow-subtle) transition-colors hover:bg-(--ex-selected-fill) focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-50"
          >
            <T>Use this folder</T>
          </button>
        </div>
      ) : null}
    </div>
  );
}
