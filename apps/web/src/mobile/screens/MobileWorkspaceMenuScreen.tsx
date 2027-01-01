import {
  Archive,
  BellRinging,
  CaretDown,
  CaretRight,
  FolderOpen,
  GearSix,
  Stack,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { UserAvatar } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import type {
  MobileInboxCategory,
  MobileOverlay,
  MobileTab,
  MobileWorkspaceViewData,
} from "../mobileState";

export function MobileWorkspaceMenuScreen({
  data,
  onClose,
  onSelectTab,
  onSelectInboxCategory,
  onOpenOverlay,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly onClose: () => void;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onSelectInboxCategory: (category: MobileInboxCategory) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
}) {
  const gt = useGT();
  const projectMeta =
    data.activeProjectName ?? gt("Projects: {count}", { count: data.projectCount });
  const workspaceMeta = data.activeProjectName
    ? `${data.hostStatusLabel} · ${data.activeProjectName}`
    : data.hostStatusLabel;

  const rows = [
    {
      icon: <Stack size={19} />,
      label: gt("Inbox"),
      meta: gt("Pending items: {count}", { count: data.pendingCards.length }),
      action: () => onSelectInboxCategory("all"),
    },
    {
      icon: <UsersThree size={19} />,
      label: gt("Bot directory"),
      meta: gt("On duty: {count}", { count: data.bots.length }),
      action: () => onSelectTab("bots"),
    },
    {
      icon: <FolderOpen size={19} />,
      label: gt("Spaces and projects"),
      meta: projectMeta,
      action: () => onSelectInboxCategory("project"),
    },
    {
      icon: <Archive size={19} />,
      label: gt("Archived notifications"),
      meta: gt("Today: {count}", { count: data.activityEntries.length }),
      action: () => onSelectInboxCategory("archive"),
    },
  ];

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="11-workspace-menu">
      <header data-mobile-part="header">
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("Close menu")}
          onClick={onClose}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <X size={18} weight="regular" />
          </span>
        </button>
        <div data-mobile-part="wordmark-wrap">
          <ExodusWordmark size="compact" />
        </div>
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("Open Settings")}
          onClick={() => onOpenOverlay("settings-overview")}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <GearSix size={18} weight="regular" />
          </span>
        </button>
      </header>

      <main data-mobile-slot="linen-stage" data-mobile-part="menu-scroll">
        <button
          type="button"
          data-mobile-slot="approval-paper"
          data-mobile-part="workspace-card"
          onClick={() => onOpenOverlay("settings-overview")}
        >
          <div data-mobile-part="row-inline-md">
            <span data-mobile-part="initials-badge">
              {data.userAvatar ? (
                <UserAvatar
                  avatar={data.userAvatar}
                  displayName={data.userDisplayName}
                  className="size-full"
                  slot="mobile-user-avatar"
                />
              ) : (
                data.userInitials
              )}
            </span>
            <div data-mobile-part="min-w-0">
              <div data-mobile-slot="title">{data.workspaceName}</div>
              <div data-mobile-slot="meta" data-mobile-part="mt-xs">
                {workspaceMeta}
              </div>
            </div>
          </div>
          <CaretDown size={15} data-mobile-part="muted-icon" />
        </button>

        <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
          {gt("Workspace")}
        </div>
        <div data-mobile-part="menu-list">
          {rows.map((row) => (
            <button key={row.label} type="button" data-mobile-part="menu-row" onClick={row.action}>
              <span data-mobile-part="menu-row-label">
                <span data-mobile-part="menu-row-icon">{row.icon}</span>
                {row.label}
              </span>
              <span data-mobile-slot="meta">{row.meta}</span>
            </button>
          ))}
        </div>

        <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-lg">
          {gt("System and preferences")}
        </div>
        <div data-mobile-part="col-gap-md">
          <button
            type="button"
            data-mobile-slot="paper-card"
            data-mobile-part="menu-pref-card"
            onClick={() => onOpenOverlay("settings-monitoring")}
          >
            <div data-mobile-part="row-inline-md">
              <BellRinging size={20} data-mobile-part="accent-icon" />
              <div data-mobile-part="min-w-0">
                <div data-mobile-slot="title" data-mobile-part="title-compact">
                  {gt("Environment monitoring")}
                </div>
                <div data-mobile-slot="meta">
                  {gt("Mail, PR and file monitoring · Active: {count}", {
                    count: data.activeMonitoringCount,
                  })}
                </div>
              </div>
            </div>
            <CaretRight size={15} data-mobile-part="muted-icon" />
          </button>

          <button
            type="button"
            data-mobile-slot="paper-card"
            data-mobile-part="menu-pref-card"
            onClick={() => onOpenOverlay("settings-overview")}
          >
            <div data-mobile-part="row-inline-md">
              <GearSix size={20} data-mobile-part="text-icon" />
              <div data-mobile-part="min-w-0">
                <div data-mobile-slot="title" data-mobile-part="title-compact">
                  {gt("Settings")}
                </div>
                <div data-mobile-slot="meta">
                  {gt("Account, appearance, models, monitoring and devices")}
                </div>
              </div>
            </div>
            <CaretRight size={15} data-mobile-part="muted-icon" />
          </button>
        </div>
      </main>
    </div>
  );
}
