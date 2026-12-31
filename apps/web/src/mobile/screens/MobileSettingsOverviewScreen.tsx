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
  readonly onOpenModelPicker: () => void;
  readonly onOpenConnections?: (() => void) | undefined;
}) {
  const gt = useGT();
  const hostState = data.hostConnectionState ?? "offline";
  const hostShortStatus =
    hostState === "connected"
      ? gt("在线")
      : hostState === "connecting"
        ? gt("连接中")
        : hostState === "unpaired"
          ? gt("未配对")
          : gt("离线");
  const currentHostLabel =
    hostState === "unpaired"
      ? gt("尚未配对主机")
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
      title: gt("偏好设置"),
      rows: [
        { icon: <UserCircle size={19} />, label: gt("账号"), value: data.userDisplayName },
        {
          icon: <Palette size={19} />,
          label: gt("外观"),
          value: data.themeLabel,
          onClick: onCycleTheme,
        },
      ],
    },
    {
      title: gt("工作区"),
      rows: [
        {
          icon: <Cpu size={19} />,
          label: gt("模型"),
          value: data.defaultModelLabel,
          onClick: onOpenModelPicker,
        },
        {
          icon: <FolderOpen size={19} />,
          label: gt("项目与访问"),
          value: gt("{count} 个目录", { count: data.projectCount }),
        },
        {
          icon: <BellRinging size={19} data-mobile-part="accent-icon" />,
          label: gt("环境监听"),
          value:
            hostState === "connected" && data.monitoringStatus === "ready"
              ? gt("{count} enabled", { count: data.activeMonitoringCount })
              : gt("Status unconfirmed"),
          accent: true,
          onClick: onOpenMonitoring,
        },
        {
          icon: <Lightning size={19} />,
          label: gt("自动化"),
          value: gt("{count} 条规则", { count: data.automationRuleCount }),
        },
      ],
    },
    {
      title: gt("设备与数据"),
      rows: [
        { icon: <Database size={19} />, label: gt("数据与存储"), value: gt("本地缓存") },
        { icon: <Info size={19} />, label: gt("关于与诊断"), value: `v${data.appVersion}` },
      ],
    },
  ];

  return (
    <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen="12-settings-overview">
      <header data-mobile-part="header">
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("返回")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} />
          </span>
        </button>
        <div data-mobile-part="header-title">{gt("设置")}</div>
        <span />
      </header>

      <main data-mobile-part="settings-v3-scroll">
        <section aria-label={gt("主主机连接")}>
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
                <span data-mobile-part="settings-host-title">{gt("主主机连接")}</span>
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
                      {row.label}
                    </span>
                    <span data-mobile-part="settings-row-value" data-accent={Boolean(row.accent)}>
                      {row.value}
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
