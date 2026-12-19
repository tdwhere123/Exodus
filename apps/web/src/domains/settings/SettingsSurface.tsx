import { T, useGT, useMessages } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent } from "react";

import { AutomationSettingsContext } from "~/domains/work/automation/GlobalAutomationsList";
import { ExternalAccountsSettingsGate } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { cn } from "~/ui/cn";
import { observeResize } from "~/ui/dom/observeResize";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { ArrowBendUpLeft, CaretRight, MagnifyingGlass, TreeStructure, X } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Skeleton } from "~/ui/layout/skeleton";
import {
  PAGE_ENTER,
  PAGE_EXIT,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import {
  computeHorizontalOverflowState,
  isSameOverflowState,
  NO_HORIZONTAL_OVERFLOW,
} from "~/ui/navigation/tabOverflow";
import { TooltipProvider, TooltipScrollDismissArea } from "~/ui/overlays/tooltip";
import { Input } from "~/ui/primitives/input";
import { Button } from "~/ui/primitives/button";
import { AppearanceSection } from "./AppearanceSection";
import { KeyboardShortcutsSection } from "./fields/KeyboardShortcutsSection";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import {
  AccountSettingsSection,
  PersonalCenterSection,
  ProfileAvatar,
} from "./PersonalCenterSection";
import { ProvidersModelsSection } from "./ProvidersModelsSection";
import { UsageSettingsSection } from "./UsageSettingsSection";
import {
  DevicesSettingsSection,
  DiagnosticsSettingsSection,
  ProjectsSettingsSection,
  SpacesSettingsSection,
} from "./WorkspaceSections";
import { SETTINGS_NAVIGATION, settingsPageFor } from "./navigation/settingsNavigation";
import { SETTINGS_SECTION_ICONS } from "./navigation/settingsSectionIcons";
import { SettingsJumpContext, SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { BackupSettingsSection } from "./sections/BackupSettingsSection";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import {
  SETTINGS_SECTIONS,
  type SettingsNavSectionId,
  type SettingsRowId,
  type SettingsRowNavigation,
} from "./settingsTypes";
import "./settings.css";

export type { SettingsSurfaceProps };
export { DeskTypography } from "./theme-editor/DeskTypography";
export { DeskPalettePicker } from "./theme-editor/DeskPalettePicker";
export { SettingsFocusBoundary } from "./focus/SettingsFocusBoundary";
export { SettingsSelect } from "./fields/SettingsFields";

// The optional library belongs to this surface only. Unconnected hosts expose no route for it.
type Pane = SettingsNavSectionId | "extensions";
const SECTION_ICONS = { ...SETTINGS_SECTION_ICONS, extensions: TreeStructure };

const STATE_CARD_CLS =
  "flex flex-col items-start gap-2.5 rounded-(--ex-radius-card) border-0 bg-(--ex-well-bg) p-5";
const STATE_TITLE_CLS = "m-0 text-(length:--ex-text-ui) font-medium text-(--ex-text)";

function revealSettingsNavItem(nav: HTMLElement, item: HTMLElement) {
  const [horiz, vert] = [nav.scrollWidth > nav.clientWidth, nav.scrollHeight > nav.clientHeight];
  if (!horiz && !vert) return;
  const [vp, bounds] = [nav.getBoundingClientRect(), item.getBoundingClientRect()];
  if (vert) {
    const top = vp.top + nav.clientTop;
    const bottom = top + nav.clientHeight;
    if (bounds.top < top) nav.scrollTop += bounds.top - top;
    else if (bounds.bottom > bottom) nav.scrollTop += bounds.bottom - bottom;
  }
  if (!horiz) return;
  const fade =
    Number.parseFloat(getComputedStyle(nav).getPropertyValue("--settings-nav-edge")) || 0;
  const gutter = Math.min(fade, Math.max(0, (vp.width - bounds.width) / 2));
  const [left, right] = [vp.left + gutter, vp.right - gutter];
  if (bounds.left < left) nav.scrollLeft += bounds.left - left;
  else if (bounds.right > right) nav.scrollLeft += bounds.right - right;
}

function SettingsNavigation({
  profile,
  libraryTitle,
  currentSection,
  onSelect,
  onClose,
}: {
  readonly profile: SettingsSurfaceProps["profile"];
  readonly libraryTitle: string | undefined;
  readonly currentSection: Pane;
  readonly onSelect: (section: Pane, row?: SettingsRowId) => void;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const translate = useMessages();
  const navRef = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const searching = terms.length > 0;
  const currentPage =
    currentSection === "extensions" ? currentSection : settingsPageFor(currentSection).id;
  const results: {
    section: Pane;
    row?: SettingsRowId;
    title: string;
    context?: string;
  }[] = [];
  if (searching) {
    const matches = (values: readonly string[]) => {
      const text = values.join(" ").toLowerCase();
      return terms.every((term) => text.includes(term));
    };
    for (const item of SETTINGS_SECTIONS) {
      const title = translate(item.title);
      const start = results.length;
      if ("rows" in item) {
        for (const row of item.rows) {
          const label = translate(row.title);
          if (matches([label, ...row.keywords])) {
            results.push({
              section: item.id,
              row: row.id,
              title: label,
              context: label === title ? "" : title,
            });
          }
        }
      }
      if (
        results.length === start &&
        matches([
          title,
          translate(item.subtitle),
          ...("pageTitle" in item ? [translate(item.pageTitle)] : []),
          ...item.keywords,
        ])
      ) {
        results.push({ section: item.id, title });
      }
    }
    if (libraryTitle && matches([libraryTitle, "skills", "SKILL.md", "技能", "邻伴", "安装技能"])) {
      results.push({ section: "extensions", title: libraryTitle });
    }
  }
  const [overflow, setOverflow] = useState(NO_HORIZONTAL_OVERFLOW);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Keep edge cues synchronized with native scrolling and measured rail geometry.
  useLayoutEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const next = computeHorizontalOverflowState(nav);
      setOverflow((cur) => (isSameOverflowState(cur, next) ? cur : next));
    };
    const resize = () => {
      const f = document.activeElement;
      const shown =
        f instanceof HTMLElement && f.matches('[data-slot="settings-nav-item"]') && nav.contains(f)
          ? f
          : nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (shown) revealSettingsNavItem(nav, shown);
      measure();
    };
    measure();
    nav.addEventListener("scroll", measure, { passive: true });
    if (searching) nav.scrollTo({ left: 0, top: 0 });
    const stop = observeResize([nav, ...nav.children], resize);
    return () => (nav.removeEventListener("scroll", measure), stop());
  }, [searching]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- An external section change reveals the selected item, without moving focus.
  useLayoutEffect(() => {
    const nav = navRef.current;
    const selected = nav?.querySelector<HTMLElement>(
      `[data-section="${searching ? currentSection : currentPage}"]`,
    );
    if (nav && selected) revealSettingsNavItem(nav, selected);
  }, [currentSection, currentPage, searching]);

  return (
    <aside
      className="box-border flex w-62 flex-none flex-col border-0 bg-(--ex-rail) px-2.5 pt-4.5 pb-4"
      data-slot="settings-nav-pane"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !searching) return;
        const input = searchInput.current;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
          input?.focus();
        } else if (event.target === input && event.key === "Enter" && results[0]) {
          event.preventDefault();
          onSelect(results[0].section, results[0].row);
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const buttons = Array.from(navRef.current?.querySelectorAll("button") ?? []);
          const index = buttons.findIndex((item) => item === event.target);
          event.preventDefault();
          const next =
            event.key === "ArrowDown" ? index + 1 : index === -1 ? buttons.length - 1 : index - 1;
          (buttons[next] ?? input)?.focus();
        }
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 pb-3.5"
        data-slot="settings-nav-header"
      >
        <h2
          className="m-0 text-(length:--ex-text-title) leading-(--ex-leading-title) font-medium tracking-(--ex-tracking-title) text-(--ex-text)"
          data-slot="settings-nav-title"
        >
          <T>Settings</T>
        </h2>
        <div data-slot="settings-find">
          <MagnifyingGlass aria-hidden="true" size={14} />
          <Input
            ref={searchInput}
            type="search"
            unstyled
            size="sm"
            aria-label={gt("Search settings")}
            placeholder={gt("Search settings")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt("Clear search")}
              onClick={() => {
                setQuery("");
                searchInput.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          )}
        </div>
        {onClose ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt("Back to workspace")}
            onClick={onClose}
          >
            <ArrowBendUpLeft size={13} weight="regular" aria-hidden="true" />
            <T>Back</T>
          </Button>
        ) : null}
      </div>
      <nav
        ref={navRef}
        aria-label={gt("Settings sections")}
        className="flex min-h-0 min-w-0 flex-col gap-4.5 overflow-y-auto"
        data-slot="settings-nav-list"
        data-overflow-start={overflow.canScrollStart ? "" : undefined}
        data-overflow-end={overflow.canScrollEnd ? "" : undefined}
        onFocus={(e) =>
          e.target.matches('[data-slot="settings-nav-item"]:focus-visible') &&
          revealSettingsNavItem(e.currentTarget, e.target)
        }
      >
        {!searching && (
          <button
            type="button"
            data-slot="settings-nav-item"
            data-section="profile"
            className="flex min-h-8 min-w-0 flex-none items-center gap-2.25 rounded-(--ex-radius-row) px-2.5 text-start text-(length:--ex-text-ui) text-(--ex-text)"
            aria-label={gt("My profile")}
            aria-current={currentPage === "profile" ? "page" : undefined}
            data-active={currentPage === "profile" ? "" : undefined}
            onClick={() => onSelect("profile")}
          >
            <ProfileAvatar profile={profile} />
            <span className="truncate">{profile.displayName || gt("My profile")}</span>
            <CaretRight className="ms-auto shrink-0" size={13} aria-hidden="true" />
          </button>
        )}
        {searching ? (
          <div data-slot="settings-find-results">
            {!results.length ? <p role="status">{gt("No matching settings")}</p> : null}
            {results.map(({ section, row, title, context }) => {
              const Icon = SECTION_ICONS[section];
              return (
                <button
                  type="button"
                  key={row ?? section}
                  data-slot="settings-nav-item"
                  data-section={section}
                  data-active={section === currentSection && !row ? "" : undefined}
                  aria-current={section === currentSection && !row ? "page" : undefined}
                  onClick={() => onSelect(section, row)}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>
                    {title}
                    {context && <small>{context}</small>}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          SETTINGS_NAVIGATION.map((group) => (
            <div
              key={group.id}
              role="group"
              aria-label={translate(group.title)}
              className="flex min-w-0 flex-col gap-0.5"
              data-slot="settings-nav-group"
              data-group={group.id}
            >
              <h3
                className="m-0 px-2.5 pt-px pb-1 text-(length:--ex-text-caption) leading-(--ex-leading-caption) font-medium text-(--ex-text-muted)"
                data-slot="settings-nav-group-title"
                aria-hidden="true"
              >
                {translate(group.title)}
              </h3>
              <div className="flex min-w-0 flex-col gap-0.5" data-slot="settings-nav-group-items">
                {(libraryTitle && group.id === "workspace"
                  ? [...group.sections, { id: "extensions" as const, title: libraryTitle }]
                  : group.sections
                ).map((item) => {
                  const sectionId = item.id;
                  const active = sectionId === currentPage;
                  const Icon = SECTION_ICONS[sectionId];
                  return (
                    <button
                      key={sectionId}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      className="flex min-h-8 w-full items-center gap-2.25 rounded-(--ex-radius-row) px-2.5 text-start text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-normal text-(--ex-text-muted) transition-[background-color,color,transform]"
                      data-slot="settings-nav-item"
                      data-section={sectionId}
                      data-active={active ? "" : undefined}
                      onClick={() => onSelect(sectionId)}
                    >
                      <span
                        className="inline-flex flex-none items-center justify-center text-current"
                        data-slot="settings-nav-icon"
                      >
                        <Icon size={15} weight="regular" aria-hidden="true" />
                      </span>
                      <span className="truncate" data-slot="settings-nav-label">
                        {item.id === "extensions"
                          ? item.title
                          : translate("pageTitle" in item ? item.pageTitle : item.title)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </nav>
    </aside>
  );
}

function SettingsState({
  status,
  errorMessage,
  onRetry,
}: Pick<SettingsSurfaceProps, "status" | "errorMessage" | "onRetry">) {
  const gt = useGT();
  if (status === "loading") {
    return (
      <div
        aria-busy="true"
        aria-label={gt("Loading settings")}
        className="flex min-w-0 flex-col gap-4"
        data-slot="settings-skeleton-stack"
      >
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-28 w-full" shape="card" />
        <Skeleton className="h-40 w-full" shape="card" />
      </div>
    );
  }
  if (status !== "error" && status !== "empty") return null;
  return (
    <div
      role={status === "error" ? "alert" : undefined}
      className={STATE_CARD_CLS}
      data-slot="settings-state-surface"
    >
      <h2 className={STATE_TITLE_CLS} data-slot="settings-state-title">
        {status === "error" ? <T>Unable to load settings</T> : <T>Settings unavailable</T>}
      </h2>
      <p className="m-0" data-slot="settings-state-description">
        {status === "error" ? (
          (errorMessage ?? <T>Check the local host connection and try again.</T>)
        ) : (
          <T>Connect to a workspace host to view and edit preferences.</T>
        )}
      </p>
      {status === "error" && onRetry ? (
        <Button size="sm" variant="secondary" onClick={onRetry}>
          <T>Retry</T>
        </Button>
      ) : null}
    </div>
  );
}

function SettingsPane({
  section,
  settings,
  onOpen,
}: {
  readonly onOpen: (section: Pane, row?: SettingsRowId) => void;
  readonly section: SettingsNavSectionId;
  readonly settings: SettingsSurfaceProps;
}) {
  if (section === "shortcuts")
    return <KeyboardShortcutsSection key={settings.environmentId ?? "unbound"} {...settings} />;
  if (section === "general") return <GeneralSettingsSection {...settings} />;
  if (section === "profile")
    return (
      <PersonalCenterSection
        {...settings}
        onOpenAccount={() => onOpen("account")}
        onOpenUsage={() => onOpen("usage")}
      />
    );
  if (section === "account") return <AccountSettingsSection {...settings} />;
  if (section === "appearance") return <AppearanceSection {...settings} />;
  if (section === "models") return <ProvidersModelsSection {...settings} />;
  if (section === "spaces") return <SpacesSettingsSection {...settings} />;
  if (section === "projects")
    return (
      <>
        {settings.partnerFilesSlot}
        <ProjectsSettingsSection {...settings} />
      </>
    );
  if (section === "usage") return <UsageSettingsSection {...settings} />;
  if (section === "devices") return <DevicesSettingsSection {...settings} />;
  if (section === "backup")
    return (
      <BackupSettingsSection
        key={settings.environmentId ?? "unbound"}
        actions={
          settings.backupActions && {
            ...settings.backupActions,
            ...(settings.partnerFilesSlot && { openCompanionFiles: () => onOpen("projects") }),
          }
        }
        diagnostics={settings.diagnostics}
        {...(settings.onReclaimDatabase && { onReclaimDatabase: settings.onReclaimDatabase })}
        environmentLabel={settings.environmentLabel}
      />
    );
  if (section === "diagnostics") return <DiagnosticsSettingsSection {...settings} />;
  return <AutomationSettingsPane section={section} settings={settings} onOpen={onOpen} />;
}

export function AutomationSettingsPane({
  section,
  settings,
  onOpen,
}: {
  readonly section: "observation" | "automations";
  readonly onOpen: (section: SettingsNavSectionId) => void;
  readonly settings: Pick<
    SettingsSurfaceProps,
    | "environmentId"
    | "renderLocalMonitoring"
    | "automationsError"
    | "onRetryAutomations"
    | "onDismissAutomationsError"
    | "automationsSlot"
  >;
}) {
  return (
    <AutomationSettingsContext value={section}>
      {section === "observation" && settings.renderLocalMonitoring?.(() => onOpen("diagnostics"))}
      {section === "observation" && (
        <div data-slot="settings-accounts-section">
          <ExternalAccountsSettingsGate
            environmentId={settings.environmentId}
            heading={
              <SettingsJumpTarget id="external-accounts">
                <T>External accounts</T>
              </SettingsJumpTarget>
            }
          />
        </div>
      )}
      {settings.automationsError ? (
        <div
          role="alert"
          className="mb-3.5 flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-diff-del-bg) px-3.5 py-2.5 text-(--ex-error)"
          data-slot="settings-inline-error-banner"
        >
          <span data-slot="settings-state-description">{settings.automationsError}</span>
          <div data-slot="settings-inline-actions">
            {settings.onRetryAutomations ? (
              <Button size="xs" variant="secondary" onClick={settings.onRetryAutomations}>
                <T>Retry</T>
              </Button>
            ) : null}
            {settings.onDismissAutomationsError ? (
              <Button size="xs" variant="ghost-muted" onClick={settings.onDismissAutomationsError}>
                <T>Dismiss</T>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {settings.automationsSlot ??
        (section === "automations" && (
          <div className={STATE_CARD_CLS} data-slot="settings-state-surface">
            <h2 className={STATE_TITLE_CLS} data-slot="settings-state-title">
              <T>No automations configured</T>
            </h2>
          </div>
        ))}
    </AutomationSettingsContext>
  );
}

export function useSettingsNavigation(
  activeSection: SettingsNavSectionId | undefined,
  defaultSection: SettingsNavSectionId = "account",
  library?: Pick<NonNullable<SettingsSurfaceProps["extensionLibrary"]>, "initiallySelected">,
) {
  const [selection, setSelection] = useState<Pane>(
    library?.initiallySelected ? "extensions" : (activeSection ?? defaultSection),
  );
  const [lastExternalSection, setLastExternalSection] = useState<SettingsNavSectionId | undefined>(
    activeSection,
  );

  if (activeSection !== lastExternalSection) {
    setLastExternalSection(activeSection);
    if (activeSection !== undefined) setSelection(activeSection);
  }

  const section =
    selection === "extensions" && !library ? (activeSection ?? defaultSection) : selection;
  return { section, setSelection };
}

export function SettingsSurface(settings: SettingsSurfaceProps) {
  const navigation = useSettingsNavigation(
    settings.activeSection,
    settings.defaultSection,
    settings.extensionLibrary,
  );
  return (
    <SettingsLayout
      {...settings}
      navigation={navigation}
      renderSection={(section, onOpen) => (
        <SettingsPane section={section} settings={settings} onOpen={onOpen} />
      )}
    />
  );
}

export function SettingsLayout(
  settings: Pick<
    SettingsSurfaceProps,
    | "profile"
    | "extensionLibrary"
    | "autosaveError"
    | "autosaveStatus"
    | "onSelectSection"
    | "onSelectNavSection"
    | "rowNavigation"
    | "onClose"
    | "dialog"
    | "dialogLabel"
    | "status"
    | "className"
    | "sectionExample"
    | "onRetry"
    | "errorMessage"
  > & {
    readonly renderSection: (
      section: SettingsNavSectionId,
      onOpen: (section: Pane, row?: SettingsRowId) => void,
    ) => ReactNode;
    readonly navigation: ReturnType<typeof useSettingsNavigation>;
  },
) {
  const { section, setSelection } = settings.navigation;
  const gt = useGT();
  const translate = useMessages();
  const prefersReducedMotion = useExodusReducedMotion();
  const {
    onSelectSection,
    onSelectNavSection,
    onClose,
    dialog = false,
    dialogLabel,
    status = "ready",
  } = settings;

  const page = section === "extensions" ? undefined : settingsPageFor(section);
  const sectionTitle = page && ("pageTitle" in page ? page.pageTitle : page.title);
  const [localJump, setLocalJump] = useState<SettingsRowNavigation | undefined>();
  const select = (next: Pane, row?: SettingsRowId) => {
    setLocalJump(next !== "extensions" && row ? { section: next, row } : undefined);
    if (section === next) return;
    setSelection(next);
    if (next === "extensions") return;
    onSelectNavSection?.(next);
    onSelectSection?.(next);
  };
  const scrollKey = page?.id ?? section;
  const scrollOffsets = useRef(new Map<Pane, number>());
  const paneTransition = prefersReducedMotion ? INSTANT_TRANSITION : PAGE_ENTER;

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={dialogLabel ?? (dialog ? gt("Workspace settings") : gt("Settings"))}
        role={dialog ? "dialog" : undefined}
        aria-modal={dialog ? "true" : undefined}
        tabIndex={dialog ? -1 : undefined}
        onKeyDown={(e: KeyboardEvent<HTMLElement>) => {
          if (e.defaultPrevented || e.nativeEvent.isComposing) return;
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && !e.altKey && !e.shiftKey) {
            if (
              e.target instanceof HTMLElement &&
              e.target.closest('input, textarea, [contenteditable="true"]')
            )
              return;
            const search = e.currentTarget.querySelector<HTMLInputElement>(
              '[data-slot="settings-find"] input',
            );
            e.preventDefault();
            search?.focus();
            search?.select();
          } else if (dialog && e.key === "Escape" && onClose) {
            e.stopPropagation();
            onClose();
          }
        }}
        data-slot="settings-surface"
        data-active-section={section}
        data-status={status}
        className={cn("block size-full min-h-0 min-w-0 flex-1", settings.className)}
      >
        <div className="flex h-full min-h-0 min-w-0 flex-row" data-slot="settings-layout">
          <SettingsNavigation
            profile={settings.profile}
            libraryTitle={settings.extensionLibrary?.title}
            currentSection={section}
            onSelect={select}
            onClose={onClose}
          />
          <div
            className="mr-2 mb-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--ex-radius-floating) bg-(--ex-canvas)"
            data-slot="settings-main"
          >
            <TooltipScrollDismissArea data-slot="settings-scroll">
              <div className="mx-auto w-full max-w-3xl min-w-0" data-slot="settings-content">
                {status === "ready" ? (
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={scrollKey}
                      ref={(node) => {
                        const scroll = node?.closest<HTMLElement>('[data-slot="settings-scroll"]');
                        if (!scroll) return;
                        if (!node?.querySelector("[data-settings-jump-active]")) {
                          scroll.scrollTop = scrollOffsets.current.get(scrollKey) ?? 0;
                        }
                        return () => {
                          scrollOffsets.current.set(scrollKey, scroll.scrollTop);
                        };
                      }}
                      initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 1, transition: INSTANT_TRANSITION }
                          : { opacity: 0, y: -4, transition: PAGE_EXIT }
                      }
                      transition={paneTransition}
                      data-slot="settings-page"
                      data-page={page?.id ?? section}
                    >
                      {section !== "profile" && (
                        <header
                          className="mb-6.5 flex flex-wrap items-center gap-x-4 gap-y-1.5"
                          data-slot="settings-page-header"
                          data-save-error={settings.autosaveStatus === "error" ? "" : undefined}
                        >
                          <h1
                            className="m-0 text-(length:--ex-text-display) leading-(--ex-leading-display) font-medium tracking-(--ex-tracking-display) text-(--ex-text)"
                            data-slot="settings-page-title"
                          >
                            {section === "extensions"
                              ? settings.extensionLibrary?.title
                              : sectionTitle && translate(sectionTitle)}
                          </h1>
                          {page && "related" in page && section !== "extensions" && (
                            <SegmentedControl<SettingsNavSectionId>
                              ariaLabel={translate(page.pageTitle)}
                              value={section}
                              onValueChange={(next) => select(next)}
                              items={[page, ...page.related].map((item) => ({
                                id: item.id,
                                label: translate(item.title),
                              }))}
                              variant="text"
                            />
                          )}
                          <div
                            className="ms-auto inline-flex min-w-0 items-center gap-2"
                            data-slot="settings-page-status"
                          >
                            <AutosaveStatus
                              status={settings.autosaveStatus ?? "idle"}
                              {...(settings.autosaveError === undefined
                                ? {}
                                : { errorMessage: settings.autosaveError })}
                            />
                            {settings.autosaveStatus === "saved" && settings.autosaveError ? (
                              <span data-slot="autosave-status-detail" role="status">
                                {settings.autosaveError}
                              </span>
                            ) : null}
                          </div>
                        </header>
                      )}
                      <SettingsJumpContext
                        value={
                          section === localJump?.section
                            ? localJump
                            : section === settings.rowNavigation?.section
                              ? settings.rowNavigation
                              : undefined
                        }
                      >
                        {section === "extensions" ? (
                          settings.extensionLibrary?.content
                        ) : (
                          <>
                            {settings.sectionExample}
                            {settings.renderSection(section, select)}
                          </>
                        )}
                      </SettingsJumpContext>
                    </motion.div>
                  </AnimatePresence>
                ) : (
                  <SettingsState {...settings} />
                )}
              </div>
            </TooltipScrollDismissArea>
          </div>
        </div>
      </section>
    </TooltipProvider>
  );
}
