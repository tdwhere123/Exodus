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
  MagnifyingGlass,
  Palette,
  SlidersHorizontal,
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
        { icon: <SlidersHorizontal size={19} />, label: gt("通用"), value: gt("简体中文 · 通知") },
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
          value: gt("{count} 项运行中", { count: data.activeMonitoringCount }),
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
        {
          icon: <Desktop size={19} />,
          label: gt("设备与连接"),
          value: data.hostStatusLabel,
          ...(onOpenConnections ? { onClick: onOpenConnections } : {}),
        },
        { icon: <Database size={19} />, label: gt("数据与存储"), value: gt("本地缓存") },
        { icon: <Info size={19} />, label: gt("关于与诊断"), value: `v${data.appVersion}` },
      ],
    },
  ];

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="12-settings-overview">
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
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("搜索设置")}
          onClick={onOpenMonitoring}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <MagnifyingGlass size={18} />
          </span>
        </button>
      </header>

      <main data-mobile-slot="linen-stage" data-mobile-part="stage-sheet-scroll">
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
              {group.title}
            </div>
            <div data-mobile-slot="paper-card" data-mobile-part="settings-card">
              {group.rows.map((row) => (
                <button
                  key={row.label}
                  type="button"
                  data-clickable={Boolean(row.onClick)}
                  data-mobile-part="settings-row"
                  onClick={row.onClick}
                >
                  <span data-mobile-part="settings-row-label">
                    <span data-mobile-part="menu-row-icon">{row.icon}</span>
                    {row.label}
                  </span>
                  <span data-mobile-part="settings-row-value" data-accent={Boolean(row.accent)}>
                    {row.value}
                    <CaretRight size={13} data-mobile-part="caret-soft" />
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
