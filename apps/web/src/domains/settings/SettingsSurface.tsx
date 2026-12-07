import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "~/ui/cn";
import { observeResize } from "~/ui/dom/observeResize";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import {
  Archive,
  ArrowBendUpLeft,
  Clock,
  Cpu,
  DeviceMobile,
  FolderSimple,
  Layout,
  Palette,
  SlidersHorizontal,
  TrendUp,
  UserCircle,
  Wrench,
  X,
} from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { EXODUS_EASE_CRISP } from "~/ui/motion/motionTokens";
import {
  computeHorizontalOverflowState,
  isSameOverflowState,
  NO_HORIZONTAL_OVERFLOW,
} from "~/ui/navigation/tabOverflow";
import { TooltipProvider, TooltipScrollDismissArea } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { AppearanceSection } from "./AppearanceSection";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import { PersonalCenterSection } from "./PersonalCenterSection";
import { ProvidersModelsSection } from "./ProvidersModelsSection";
import {
  isSettingsSectionId,
  type SettingsNavSectionId,
  type SettingsSurfaceProps,
} from "./settingsTypes";
import { ExternalAccountsSettingsGate } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { UsageSettingsSection } from "./UsageSettingsSection";
import {
  DevicesSettingsSection,
  DiagnosticsSettingsSection,
  ProjectsSettingsSection,
  SpacesSettingsSection,
} from "./WorkspaceSections";
import { BackupSettingsSection } from "./sections/BackupSettingsSection";
import "./settings.css";

const sectionIcons = {
  general: SlidersHorizontal,
  profile: UserCircle,
  appearance: Palette,
  models: Cpu,
  projects: FolderSimple,
  automations: Clock,
  spaces: Layout,
  usage: TrendUp,
  devices: DeviceMobile,
  diagnostics: Wrench,
  backup: Archive,
} satisfies Record<SettingsNavSectionId, typeof Cpu>;

const NAV_GROUPS: ReadonlyArray<ReadonlyArray<SettingsNavSectionId>> = [
  ["general", "profile", "appearance"],
  ["models", "projects", "automations", "spaces", "usage"],
  ["devices", "diagnostics", "backup"],
];

function renderSectionLabel(section: SettingsNavSectionId): ReactNode {
  switch (section) {
    case "general":
      return <T>General</T>;
    case "profile":
      return <T>Personal Center</T>;
    case "appearance":
      return <T>Appearance & Editor</T>;
    case "models":
      return <T>Models & Pi Runtime</T>;
    case "projects":
      return <T>Projects & Worktrees</T>;
    case "automations":
      return <T>Automations & Subscriptions</T>;
    case "spaces":
      return <T>Spaces & Plugins</T>;
    case "usage":
      return <T>Usage</T>;
    case "devices":
      return <T>Host, Voice & Shortcuts</T>;
    case "backup":
      return <T>Backup & Restore</T>;
    case "diagnostics":
      return <T>Storage, Diagnostics & About</T>;
  }
}

function revealSettingsNavItem(nav: HTMLElement, item: HTMLElement) {
  if (nav.scrollWidth <= nav.clientWidth) return;
  const viewport = nav.getBoundingClientRect();
  const bounds = item.getBoundingClientRect();
  const fade = Number.parseFloat(getComputedStyle(nav).getPropertyValue("--settings-nav-edge")) || 0;
  const gutter = Math.min(fade, Math.max(0, (viewport.width - bounds.width) / 2));
  const left = viewport.left + gutter;
  const right = viewport.right - gutter;
  if (bounds.left < left) nav.scrollLeft += bounds.left - left;
  else if (bounds.right > right) nav.scrollLeft += bounds.right - right;
}

function SettingsNavigation({
  currentSection,
  onSelect,
  onClose,
}: {
  readonly currentSection: SettingsNavSectionId;
  readonly onSelect: (section: SettingsNavSectionId) => void;
  readonly onClose?: (() => void) | undefined;
}) {
  const gt = useGT();
  const navigation = useRef<HTMLElement>(null);

  const [overflow, setOverflow] = useState(NO_HORIZONTAL_OVERFLOW);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Keep edge cues synchronized with native scrolling and measured rail geometry.
  useLayoutEffect(() => {
    const nav = navigation.current;
    if (!nav) return;
    const measure = () => {
      const next = computeHorizontalOverflowState(nav);
      setOverflow((current) => (isSameOverflowState(current, next) ? current : next));
    };
    const resize = () => {
      const focused = document.activeElement;
      const shown =
        focused instanceof HTMLElement &&
        focused.matches('[data-slot="settings-nav-item"]') &&
        nav.contains(focused)
          ? focused
          : nav.querySelector<HTMLElement>('[aria-current="page"]');
      if (shown) revealSettingsNavItem(nav, shown);
      measure();
    };
    measure();
    nav.addEventListener("scroll", measure, { passive: true });
    const stopObserving = observeResize([nav, ...nav.children], resize);
    return () => {
      nav.removeEventListener("scroll", measure);
      stopObserving();
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- An external section change reveals the selected item, without moving focus.
  useLayoutEffect(() => {
    const nav = navigation.current;
    const selected = nav?.querySelector<HTMLElement>(`[data-section="${currentSection}"]`);
    if (nav && selected) revealSettingsNavItem(nav, selected);
  }, [currentSection]);

  return (
    <aside data-slot="settings-nav-pane">
      <div data-slot="settings-nav-header">
        <h2 data-slot="settings-nav-title">
          <T>Settings</T>
        </h2>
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
        ref={navigation}
        aria-label={gt("Settings sections")}
        data-slot="settings-nav-list"
        data-overflow-start={overflow.canScrollStart ? "" : undefined}
        data-overflow-end={overflow.canScrollEnd ? "" : undefined}
        onFocus={(event) => {
          if (event.target.matches('[data-slot="settings-nav-item"]:focus-visible')) {
            revealSettingsNavItem(event.currentTarget, event.target);
          }
        }}
      >
        {NAV_GROUPS.map((group, groupIndex) => (
          <div key={group[0]} data-slot="settings-nav-group" data-group-index={groupIndex}>
            {group.map((sectionId) => {
              const active = sectionId === currentSection;
              const Icon = sectionIcons[sectionId];
              return (
                <button
                  key={sectionId}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  data-slot="settings-nav-item"
                  data-section={sectionId}
                  data-active={active ? "" : undefined}
                  onClick={() => onSelect(sectionId)}
                >
                  <span data-slot="settings-nav-icon">
                    <Icon size={15} weight="regular" aria-hidden="true" />
                  </span>
                  <span data-slot="settings-nav-label">{renderSectionLabel(sectionId)}</span>
                </button>
              );
            })}
          </div>
        ))}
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
      <div aria-busy="true" aria-label={gt("Loading settings")} data-slot="settings-skeleton-stack">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-28 w-full" shape="card" />
        <Skeleton className="h-40 w-full" shape="card" />
      </div>
    );
  }

  if (status === "error") {
    return (
      <div role="alert" data-slot="settings-state-surface">
        <h2 data-slot="settings-state-title">
          <T>Unable to load settings</T>
        </h2>
        <p data-slot="settings-state-description">
          {errorMessage ?? <T>Check the local host connection and try again.</T>}
        </p>
        {onRetry ? (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <T>Retry</T>
          </Button>
        ) : null}
      </div>
    );
  }

  if (status === "empty") {
    return (
      <div data-slot="settings-state-surface">
        <h2 data-slot="settings-state-title">
          <T>Settings unavailable</T>
        </h2>
        <p data-slot="settings-state-description">
          <T>Connect to a workspace host to view and edit preferences.</T>
        </p>
      </div>
    );
  }

  return null;
}

function SettingsPane({
  section,
  settings,
}: {
  readonly section: SettingsNavSectionId;
  readonly settings: SettingsSurfaceProps;
}) {
  switch (section) {
    case "general":
      return <GeneralSettingsSection {...settings} />;
    case "profile":
      return <PersonalCenterSection {...settings} />;
    case "appearance":
      return <AppearanceSection {...settings} />;
    case "models":
      return <ProvidersModelsSection {...settings} />;
    case "spaces":
      return <SpacesSettingsSection {...settings} />;
    case "projects":
      return (
        <>
          <ProjectsSettingsSection {...settings} />
          {settings.issueTrackersSlot}
        </>
      );
    case "usage":
      return <UsageSettingsSection {...settings} />;
    case "devices":
      return <DevicesSettingsSection {...settings} />;
    case "backup":
      return (
        <BackupSettingsSection
          actions={settings.backupActions}
          environmentLabel={settings.environmentLabel}
        />
      );
    case "diagnostics":
      return <DiagnosticsSettingsSection {...settings} />;
    case "automations":
      return (
        <>
          {settings.automationsError ? (
            <div role="alert" data-slot="settings-inline-error-banner">
              <span data-slot="settings-state-description">{settings.automationsError}</span>
              <div data-slot="settings-inline-actions">
                {settings.onRetryAutomations ? (
                  <Button size="xs" variant="secondary" onClick={settings.onRetryAutomations}>
                    <T>Retry</T>
                  </Button>
                ) : null}
                {settings.onDismissAutomationsError ? (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={settings.onDismissAutomationsError}
                  >
                    <T>Dismiss</T>
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <ExternalAccountsSettingsGate />
          {settings.automationsSlot ?? (
            <div data-slot="settings-state-surface">
              <h2 data-slot="settings-state-title">
                <T>No automations configured</T>
              </h2>
            </div>
          )}
        </>
      );
  }
}

export function SettingsSurface(settings: SettingsSurfaceProps) {
  const gt = useGT();
  const prefersReducedMotion = useReducedMotion();
  const {
    activeSection,
    defaultSection = "profile",
    onSelectSection,
    onSelectNavSection,
    onClose,
    dialog = false,
    dialogLabel,
    status = "ready",
  } = settings;

  const [selection, setSelection] = useState<SettingsNavSectionId>(activeSection ?? defaultSection);
  const [lastExternalSection, setLastExternalSection] = useState<SettingsNavSectionId | undefined>(
    activeSection,
  );

  if (activeSection !== lastExternalSection) {
    setLastExternalSection(activeSection);
    if (activeSection !== undefined) {
      setSelection(activeSection);
    }
  }

  const section = selection;

  const select = (next: SettingsNavSectionId) => {
    if (section === next) return;
    setSelection(next);
    onSelectNavSection?.(next);
    if (isSettingsSectionId(next)) {
      onSelectSection?.(next);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (dialog && event.key === "Escape" && !event.defaultPrevented && onClose) {
      event.stopPropagation();
      onClose();
    }
  };

  const paneTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.18, ease: EXODUS_EASE_CRISP };

  return (
    <TooltipProvider delay={180}>
      <section
        aria-label={dialogLabel ?? (dialog ? gt("Workspace settings") : gt("Settings"))}
        role={dialog ? "dialog" : undefined}
        aria-modal={dialog ? "true" : undefined}
        tabIndex={dialog ? -1 : undefined}
        onKeyDown={dialog ? handleKeyDown : undefined}
        data-slot="settings-surface"
        data-active-section={section}
        data-status={status}
        data-bio-empty={
          status === "ready" && settings.profile.bio.trim().length === 0 ? "" : undefined
        }
        className={cn(settings.className)}
      >
        <div data-slot="settings-layout">
          <SettingsNavigation currentSection={section} onSelect={select} onClose={onClose} />
          <div data-slot="settings-main">
            {onClose && (
              <div data-slot="settings-topbar">
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt("Close settings")}
                  onClick={onClose}
                >
                  <X size={15} weight="regular" aria-hidden="true" />
                </Button>
              </div>
            )}
            <TooltipScrollDismissArea key={section} data-slot="settings-scroll">
              <div data-slot="settings-content">
                {status === "ready" ? (
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={section}
                      initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={
                        prefersReducedMotion
                          ? { opacity: 1 }
                          : { opacity: 0, y: -4, transition: { duration: 0.12 } }
                      }
                      transition={paneTransition}
                    >
                      {section !== "profile" && (
                        <header data-slot="settings-page-header">
                          <h1 data-slot="settings-page-title">{renderSectionLabel(section)}</h1>
                          <div data-slot="settings-page-status">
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
                      <SettingsPane section={section} settings={settings} />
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
