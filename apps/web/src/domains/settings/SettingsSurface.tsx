import { T, useGT, useMessages } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState, type ReactNode, type KeyboardEvent } from "react";

import { AutomationSettingsContext } from "~/domains/work/automation/GlobalAutomationsList";
import { ExternalAccountsSettingsGate } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { cn } from "~/ui/cn";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Skeleton } from "~/ui/layout/skeleton";
import {
  PAGE_ENTER,
  PAGE_EXIT,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { TooltipProvider, TooltipScrollDismissArea } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { AppearanceSection } from "./AppearanceSection";
import { KeyboardShortcutsSection } from "./fields/KeyboardShortcutsSection";
import { GeneralSettingsSection } from "./GeneralSettingsSection";
import { AccountSettingsSection, PersonalCenterSection } from "./PersonalCenterSection";
import { ProvidersModelsSection } from "./ProvidersModelsSection";
import { UsageSettingsSection } from "./UsageSettingsSection";
import {
  DevicesSettingsSection,
  DiagnosticsSettingsSection,
  ProjectsSettingsSection,
  SpacesSettingsSection,
} from "./WorkspaceSections";
import { settingsPageFor } from "./navigation/settingsNavigation";
import { SettingsJumpContext, SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { BackupSettingsSection } from "./sections/BackupSettingsSection";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import {
  type SettingsNavSectionId,
  type SettingsRowId,
  type SettingsRowNavigation,
} from "./settingsTypes";
import { SettingsNavigation, type Pane, type NavigationProps } from "./navigation/SettingsRail";
import "./settings.css";

export type { SettingsSurfaceProps };
export { DeskTypography } from "./theme-editor/DeskTypography";
export { DeskPalettePicker } from "./theme-editor/DeskPalettePicker";
export { SettingsFocusBoundary } from "./focus/SettingsFocusBoundary";
export { SettingsSelect } from "./fields/SettingsFields";

const STATE_CARD_CLS =
  "flex flex-col items-start gap-2.5 rounded-(--ex-radius-card) border-0 bg-(--ex-well-bg) p-5";
const STATE_TITLE_CLS = "m-0 text-(length:--ex-text-ui) font-medium text-(--ex-text)";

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

type LayoutProps = Pick<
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
    onOpen: NavigationProps["onSelect"],
  ) => ReactNode;
  readonly navigation: ReturnType<typeof useSettingsNavigation>;
};

export function SettingsLayout(settings: LayoutProps) {
  const { section, setSelection } = settings.navigation;
  const gt = useGT();
  const { onClose, dialog = false, dialogLabel, status = "ready" } = settings;
  const [localJump, setLocalJump] = useState<SettingsRowNavigation | undefined>();
  const select = (next: Pane, row?: SettingsRowId) => {
    setLocalJump(next !== "extensions" && row ? { section: next, row } : undefined);
    if (section === next) return;
    setSelection(next);
    if (next === "extensions") return;
    settings.onSelectNavSection?.(next);
    settings.onSelectSection?.(next);
  };
  const scrollOffsets = useRef(new Map<Pane, number>());
  const pageProps = { settings, select, localJump, scrollOffsets };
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
            className="my-2 mr-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-(--ex-radius-floating) bg-(--ex-canvas)"
            data-slot="settings-main"
          >
            <TooltipScrollDismissArea data-slot="settings-scroll">
              <div className="mx-auto w-full max-w-3xl min-w-0" data-slot="settings-content">
                {status === "ready" ? (
                  <SettingsPage {...pageProps} />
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

function SettingsPage(props: {
  settings: LayoutProps;
  select: NavigationProps["onSelect"];
  localJump: SettingsRowNavigation | undefined;
  scrollOffsets: { current: Map<Pane, number> };
}) {
  const { settings, select, localJump, scrollOffsets } = props;
  const { section } = settings.navigation;
  const translate = useMessages();
  const prefersReducedMotion = useExodusReducedMotion();
  const page = section === "extensions" ? undefined : settingsPageFor(section);
  const sectionTitle = page && ("pageTitle" in page ? page.pageTitle : page.title);
  const scrollKey = page?.id ?? section;
  const paneTransition = prefersReducedMotion ? INSTANT_TRANSITION : PAGE_ENTER;

  return (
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
        data-page={scrollKey}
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
  );
}
