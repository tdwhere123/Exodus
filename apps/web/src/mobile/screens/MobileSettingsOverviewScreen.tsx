import {
  ArrowLeft,
  BellRinging,
  CaretRight,
  Cpu,
  Database,
  Desktop,
  FolderOpen,
  Info,
  Lightning,
  Palette,
  UserCircle,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";

import type { MobileWorkspaceViewData } from "../mobileState";

export function MobileSettingsOverviewScreen({
  data,
  onBack,
  onOpenMonitoring,
  onCycleTheme,
  onOpenModelPicker,
  onOpenConnections,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly onBack: () => void;
  readonly onOpenMonitoring: () => void;
  readonly onCycleTheme: () => void;
  readonly onOpenModelPicker?: (() => void) | undefined;
  readonly onOpenConnections?: (() => void) | undefined;
}) {
  const gt = useGT();
  const hostState = data.hostConnectionState ?? "offline";
  const hostShortStatus =
    hostState === "connected"
      ? gt("Online")
      : hostState === "connecting"
        ? gt("Connecting")
        : hostState === "unpaired"
          ? gt("Unpaired")
          : gt("Offline");
  const currentHostLabel =
    hostState === "unpaired"
      ? gt("No host paired")
      : (data.environments?.find((entry) => entry.environmentId === data.environmentId)?.label ??
        data.workspaceName);

  const groups: ReadonlyArray<{
    readonly title: string;
    readonly rows: ReadonlyArray<{
      readonly icon: ReactNode;
      readonly label: string;
      readonly value: string;
      readonly accent?: boolean;
      readonly onClick?: () => void;
    }>;
  }> = [
    {
      title: gt("Preferences"),
      rows: [
        { icon: <UserCircle size={19} />, label: gt("Account"), value: data.userDisplayName },
        {
          icon: <Palette size={19} />,
          label: gt("Appearance"),
          value: data.themeLabel,
          onClick: onCycleTheme,
        },
      ],
    },
    {
      title: gt("Workspace"),
      rows: [
        {
          icon: <Cpu size={19} />,
          label: gt("Models"),
          value: data.defaultModelLabel,
          ...(onOpenModelPicker ? { onClick: onOpenModelPicker } : {}),
        },
        {
          icon: <FolderOpen size={19} />,
          label: gt("Projects & access"),
          value: gt("Folders: {count}", { count: data.projectCount }),
        },
        {
          icon: <BellRinging size={19} data-mobile-part="accent-icon" />,
          label: gt("Environment monitoring"),
          value:
            hostState === "connected" && data.monitoringStatus === "ready"
              ? gt("{count} enabled", { count: data.activeMonitoringCount })
              : gt("Status unconfirmed"),
          accent: true,
          onClick: onOpenMonitoring,
        },
        {
          icon: <Lightning size={19} />,
          label: gt("Automation"),
          value: gt("Rules: {count}", { count: data.automationRuleCount }),
        },
      ],
    },
    {
      title: gt("Devices & data"),
      rows: [
        { icon: <Database size={19} />, label: gt("Data & storage"), value: gt("Local cache") },
        {
          icon: <Info size={19} />,
          label: gt("About & diagnostics"),
          value: `v${data.appVersion}`,
        },
      ],
    },
  ];

  return (
    <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen="12-settings-overview">
      <header data-mobile-part="header">
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("Back")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} />
          </span>
        </button>
        <div data-mobile-part="header-title">{gt("Settings")}</div>
        <span />
      </header>

      <main data-mobile-part="settings-v3-scroll">
        <section aria-label={gt("Primary host connection")}>
          <button
            type="button"
            data-mobile-slot="paper-card"
            data-mobile-part="settings-host-card"
            data-clickable={Boolean(onOpenConnections)}
            onClick={onOpenConnections}
            disabled={!onOpenConnections}
          >
            <span data-mobile-part="settings-host-left">
              <span data-mobile-part="menu-row-icon">
                <Desktop size={20} />
              </span>
              <span data-mobile-part="settings-host-text">
                <span data-mobile-part="settings-host-title">{gt("Primary host connection")}</span>
                <span data-mobile-part="settings-host-sub">{currentHostLabel}</span>
              </span>
            </span>
            <span data-mobile-part="settings-host-status" data-online={hostState === "connected"}>
              <span
                data-mobile-part={hostState === "connected" ? "dot-accent" : "dot-muted"}
                aria-hidden="true"
              />
              <span>{hostShortStatus}</span>
              {onOpenConnections ? <CaretRight size={13} data-mobile-part="caret-soft" /> : null}
            </span>
          </button>
        </section>

        {groups.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
              {group.title}
            </div>
            <div data-mobile-slot="paper-card" data-mobile-part="settings-v3-card">
              {group.rows.map((row) => {
                const content = (
                  <>
                    <span data-mobile-part="settings-row-label">
                      <span data-mobile-part="menu-row-icon">{row.icon}</span>
                      <span>{row.label}</span>
                    </span>
                    <span data-mobile-part="settings-row-value" data-accent={Boolean(row.accent)}>
                      <span>{row.value}</span>
                      {row.onClick ? <CaretRight size={13} data-mobile-part="caret-soft" /> : null}
                    </span>
                  </>
                );
                return row.onClick ? (
                  <button
                    key={row.label}
                    type="button"
                    data-clickable
                    data-mobile-part="settings-v3-row"
                    onClick={row.onClick}
                  >
                    {content}
                  </button>
                ) : (
                  <div key={row.label} data-clickable={false} data-mobile-part="settings-v3-row">
                    {content}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
