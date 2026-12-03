import { T, useGT } from "gt-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "~/ui/cn";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import {
  Clock,
  Cpu,
  DeviceMobile,
  FolderSimple,
  Layout,
  Palette,
  UserCircle,
  Wrench,
  X,
} from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { TooltipProvider, TooltipScrollDismissArea } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { AppearanceSection } from "./AppearanceSection";
import { PersonalCenterSection } from "./PersonalCenterSection";
import { ProvidersModelsSection } from "./ProvidersModelsSection";
import {
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
  type SettingsSurfaceProps,
} from "./settingsTypes";
import {
  DevicesSettingsSection,
  DiagnosticsSettingsSection,
  ProjectsSettingsSection,
  SpacesSettingsSection,
} from "./WorkspaceSections";
import "./settings.css";

const sectionIcons = {
  profile: UserCircle,
  appearance: Palette,
  models: Cpu,
  automations: Clock,
  spaces: Layout,
  projects: FolderSimple,
  devices: DeviceMobile,
  diagnostics: Wrench,
} satisfies Record<SettingsSectionId, typeof Cpu>;

function renderSectionLabel(section: SettingsSectionId): ReactNode {
  switch (section) {
    case "profile":
      return <T>Personal Center</T>;
    case "appearance":
      return <T>Appearance</T>;
    case "models":
      return <T>Models & Pi Runtime</T>;
    case "automations":
      return <T>Automations & Subscriptions</T>;
    case "spaces":
      return <T>Spaces & Views</T>;
    case "projects":
      return <T>Projects & Access</T>;
    case "devices":
      return <T>Host & Clients</T>;
    case "diagnostics":
      return <T>Storage & Diagnostics</T>;
  }
}

function SettingsNavigation({
  currentSection,
  onSelect,
}: {
  currentSection: SettingsSectionId;
  onSelect: (section: SettingsSectionId) => void;
}) {
  const gt = useGT();
  return (
    <aside data-slot="settings-nav-pane">
      <div data-slot="settings-nav-header">
        <h2 data-slot="settings-nav-title">
          <T>Settings</T>
        </h2>
      </div>
      <nav aria-label={gt("Settings sections")} data-slot="settings-nav-list">
        {SETTINGS_SECTION_IDS.map((sectionId) => {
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
  section: SettingsSectionId;
  settings: SettingsSurfaceProps;
}) {
  switch (section) {
    case "profile":
      return <PersonalCenterSection {...settings} />;
    case "appearance":
      return <AppearanceSection {...settings} />;
    case "models":
      return <ProvidersModelsSection {...settings} />;
    case "spaces":
      return <SpacesSettingsSection {...settings} />;
    case "projects":
      return <ProjectsSettingsSection {...settings} />;
    case "devices":
      return <DevicesSettingsSection {...settings} />;
    case "diagnostics":
      return <DiagnosticsSettingsSection {...settings} />;
    case "automations":
      return (
        settings.automationsSlot ?? (
          <div data-slot="settings-state-surface">
            <h2 data-slot="settings-state-title">
              <T>No automations configured</T>
            </h2>
          </div>
        )
      );
  }
}

export function SettingsSurface(settings: SettingsSurfaceProps) {
  const gt = useGT();
  const {
    activeSection,
    defaultSection = "profile",
    onSelectSection,
    onClose,
    dialog = false,
    dialogLabel,
    status = "ready",
  } = settings;
  const [selection, setSelection] = useState(defaultSection);
  const section = activeSection ?? selection;
  const select = (next: SettingsSectionId) => {
    if (section === next) return;
    if (activeSection === undefined) setSelection(next);
    onSelectSection?.(next);
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (dialog && event.key === "Escape" && !event.defaultPrevented && onClose) {
      event.stopPropagation();
      onClose();
    }
  };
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
          <SettingsNavigation currentSection={section} onSelect={select} />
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
                  <>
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
                  </>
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
