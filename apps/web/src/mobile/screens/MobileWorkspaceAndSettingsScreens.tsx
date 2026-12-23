import {
  Archive,
  ArrowLeft,
  BellRinging,
  CalendarBlank,
  CaretDown,
  CaretRight,
  Cpu,
  Database,
  Desktop,
  Envelope,
  FolderOpen,
  GearSix,
  GitPullRequest,
  Info,
  Lightning,
  MagnifyingGlass,
  Palette,
  Plus,
  RssSimple,
  SlidersHorizontal,
  Stack,
  UserCircle,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";

import { ExodusWordmark } from "~/ui/brand/ExodusWordmark";
import type {
  MobileInboxCategory,
  MobileMonitoringSource,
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
  const rows = [
    {
      icon: <Stack size={19} />,
      label: gt("收件箱"),
      meta: gt("{count} 条待处理", { count: data.pendingCards.length }),
      action: () => onSelectInboxCategory("cards"),
    },
    {
      icon: <UsersThree size={19} />,
      label: gt("Bot 名录"),
      meta: gt("{count} 位在岗", { count: data.bots.length }),
      action: () => onSelectTab("bots"),
    },
    {
      icon: <FolderOpen size={19} />,
      label: gt("空间与项目"),
      meta: data.activeProjectName,
      action: () => onSelectInboxCategory("project"),
    },
    {
      icon: <Archive size={19} />,
      label: gt("通知归档"),
      meta: gt("今日 {count} 条", { count: data.activityEntries.length }),
      action: () => onSelectInboxCategory("archive"),
    },
  ];

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="11-workspace-menu">
      <header
        style={{
          height: 54,
          padding: "0 14px",
          display: "grid",
          gridTemplateColumns: "48px 1fr 48px",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("关闭菜单")}
          onClick={onClose}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <X size={18} weight="regular" />
          </span>
        </button>
        <div style={{ display: "flex", justifyContent: "center", color: "var(--ex-text)" }}>
          <ExodusWordmark size="compact" />
        </div>
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("打开设置")}
          onClick={() => onOpenOverlay("settings-overview")}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <MagnifyingGlass size={18} weight="regular" />
          </span>
        </button>
      </header>

      <main
        data-mobile-slot="linen-stage"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          margin: "2px 8px 0 8px",
          borderRadius: "26px 26px 0 0",
          padding: "20px 18px max(env(safe-area-inset-bottom, 0px), 24px) 18px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <button
          type="button"
          data-mobile-slot="approval-paper"
          onClick={() => onOpenOverlay("settings-overview")}
          style={{
            width: "100%",
            padding: "14px 16px",
            border: "none",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            textAlign: "left",
            cursor: "pointer",
            marginBottom: 24,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span
              style={{
                width: 40,
                height: 40,
                borderRadius: 999,
                background: "rgba(33, 99, 78, 0.12)",
                color: "var(--ex-accent)",
                fontSize: "calc(var(--ex-text-body) + 0.5px)",
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {data.userInitials}
            </span>
            <div>
              <div data-mobile-slot="title">{data.workspaceName}</div>
              <div data-mobile-slot="meta" style={{ marginTop: 2 }}>
                {data.hostStatusLabel} · {data.activeProjectName}
              </div>
            </div>
          </div>
          <CaretDown size={15} style={{ color: "var(--ex-text-muted)" }} />
        </button>

        <div data-mobile-slot="kicker" style={{ padding: "0 4px 8px 4px" }}>
          {gt("工作区")}
        </div>
        <div style={{ display: "flex", flexDirection: "column", marginBottom: 22 }}>
          {rows.map((row) => (
            <button
              key={row.label}
              type="button"
              onClick={row.action}
              style={{
                width: "100%",
                minHeight: 52,
                padding: "0 6px",
                border: "none",
                background: "transparent",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                cursor: "pointer",
              }}
            >
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 12,
                  fontSize: "var(--ex-text-title)",
                  fontWeight: 500,
                  color: "#15241c",
                }}
              >
                <span style={{ color: "var(--ex-text-muted)", display: "inline-flex" }}>
                  {row.icon}
                </span>
                {row.label}
              </span>
              <span data-mobile-slot="meta">{row.meta}</span>
            </button>
          ))}
        </div>

        <div data-mobile-slot="kicker" style={{ padding: "0 4px 10px 4px" }}>
          {gt("系统与偏好")}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <button
            type="button"
            data-mobile-slot="paper-card"
            onClick={() => onOpenOverlay("settings-monitoring")}
            style={{
              width: "100%",
              minHeight: 62,
              border: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <BellRinging size={20} style={{ color: "var(--ex-accent)" }} />
              <div>
                <div
                  data-mobile-slot="title"
                  style={{ fontSize: "calc(var(--ex-text-title) - 0.5px)" }}
                >
                  {gt("环境监听")}
                </div>
                <div data-mobile-slot="meta">
                  {gt("邮件、PR 与文件监听 · {count} 项运行中", {
                    count: data.activeMonitoringCount,
                  })}
                </div>
              </div>
            </div>
            <CaretRight size={15} style={{ color: "var(--ex-text-muted)" }} />
          </button>

          <button
            type="button"
            data-mobile-slot="paper-card"
            onClick={() => onOpenOverlay("settings-overview")}
            style={{
              width: "100%",
              minHeight: 62,
              border: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <GearSix size={20} style={{ color: "var(--ex-text)" }} />
              <div>
                <div
                  data-mobile-slot="title"
                  style={{ fontSize: "calc(var(--ex-text-title) - 0.5px)" }}
                >
                  {gt("设置")}
                </div>
                <div data-mobile-slot="meta">{gt("账号、外观、模型、监听与设备")}</div>
              </div>
            </div>
            <CaretRight size={15} style={{ color: "var(--ex-text-muted)" }} />
          </button>
        </div>
      </main>
    </div>
  );
}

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
          icon: <BellRinging size={19} style={{ color: "var(--ex-accent)" }} />,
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
      <header
        style={{
          height: 54,
          padding: "0 14px",
          display: "grid",
          gridTemplateColumns: "48px 1fr 48px",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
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
        <div
          style={{
            textAlign: "center",
            fontSize: "calc(var(--ex-text-title) + 1px)",
            fontWeight: 600,
            color: "var(--ex-text)",
          }}
        >
          {gt("设置")}
        </div>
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

      <main
        data-mobile-slot="linen-stage"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          margin: "2px 8px 0 8px",
          borderRadius: "26px 26px 0 0",
          padding: "18px 16px max(env(safe-area-inset-bottom, 0px), 24px) 16px",
          display: "flex",
          flexDirection: "column",
          gap: 18,
        }}
      >
        {groups.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <div data-mobile-slot="kicker" style={{ padding: "0 4px 8px 4px" }}>
              {group.title}
            </div>
            <div data-mobile-slot="paper-card" style={{ padding: "4px 14px" }}>
              {group.rows.map((row) => (
                <button
                  key={row.label}
                  type="button"
                  onClick={row.onClick}
                  style={{
                    width: "100%",
                    minHeight: 50,
                    padding: "0 2px",
                    border: "none",
                    background: "transparent",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    cursor: row.onClick ? "pointer" : "default",
                  }}
                >
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 11,
                      fontSize: "calc(var(--ex-text-title) - 0.5px)",
                      fontWeight: 600,
                      letterSpacing: "-0.01em",
                      color: "#15241c",
                    }}
                  >
                    <span style={{ color: "var(--ex-text-muted)", display: "inline-flex" }}>
                      {row.icon}
                    </span>
                    {row.label}
                  </span>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                      fontSize: "calc(var(--ex-text-ui) + 0.5px)",
                      fontWeight: row.accent ? 500 : 400,
                      color: row.accent ? "var(--ex-accent)" : "var(--ex-text-muted)",
                    }}
                  >
                    {row.value}
                    <CaretRight size={13} style={{ opacity: 0.65 }} />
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

function renderMonitoringIcon(kind: MobileMonitoringSource["kind"]): ReactNode {
  switch (kind) {
    case "github":
      return <GitPullRequest size={19} style={{ color: "var(--ex-accent)" }} />;
    case "mail":
      return <Envelope size={19} style={{ color: "var(--ex-accent)" }} />;
    case "calendar":
      return <CalendarBlank size={19} style={{ color: "var(--ex-text-muted)" }} />;
    case "rss":
      return <RssSimple size={19} style={{ color: "var(--ex-accent)" }} />;
    default:
      return <FolderOpen size={17} style={{ color: "var(--ex-accent)" }} />;
  }
}

export function MobileSettingsMonitoringScreen({
  data,
  onBack,
  onToggleSource,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly onBack: () => void;
  readonly onToggleSource: (source: MobileMonitoringSource) => void;
}) {
  const gt = useGT();
  return (
    <div
      data-mobile-slot="screen"
      data-stage="desk-wash"
      data-mobile-screen="13-settings-monitoring"
    >
      <header
        style={{
          height: 54,
          padding: "0 14px",
          display: "grid",
          gridTemplateColumns: "48px 1fr 48px",
          alignItems: "center",
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("返回设置")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} />
          </span>
        </button>
        <div
          style={{
            textAlign: "center",
            fontSize: "calc(var(--ex-text-title) + 1px)",
            fontWeight: 600,
            color: "var(--ex-text)",
          }}
        >
          {gt("环境监听")}
        </div>
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("新增监听源")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <Plus size={18} />
          </span>
        </button>
      </header>

      <main
        data-mobile-slot="linen-stage"
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          margin: "2px 8px 0 8px",
          borderRadius: "26px 26px 0 0",
          padding: "18px 16px max(env(safe-area-inset-bottom, 0px), 24px) 16px",
          display: "flex",
          flexDirection: "column",
          gap: 18,
        }}
      >
        <section data-mobile-slot="approval-paper" style={{ padding: "16px 18px" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 8,
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                fontSize: "var(--ex-text-title)",
                fontWeight: 500,
                color: "var(--ex-text)",
              }}
            >
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: "var(--ex-accent)",
                }}
              />
              {gt("主主机监听运行中")}
            </span>
            <span
              style={{ fontSize: "var(--ex-text-ui)", fontWeight: 500, color: "var(--ex-accent)" }}
            >
              {gt("{count} 项活跃", { count: data.activeMonitoringCount })}
            </span>
          </div>
          <p data-mobile-slot="body" style={{ margin: 0, fontSize: "var(--ex-text-body)" }}>
            {gt("只读订阅外部账号与本地工作区变更，触发的通知按来源自动归类并堆叠进首页收件箱。")}
          </p>
        </section>

        <section aria-label={gt("外部账号与订阅源")}>
          <div data-mobile-slot="kicker" style={{ padding: "0 4px 10px 4px" }}>
            {gt("外部账号与订阅源")}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {data.monitoringSources.length > 0 ? (
              data.monitoringSources.map((source) => (
                <div
                  key={source.id}
                  data-mobile-slot="paper-card"
                  style={{
                    padding: "14px 16px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    {renderMonitoringIcon(source.kind)}
                    <div style={{ minWidth: 0 }}>
                      <div
                        data-mobile-slot="title"
                        style={{ fontSize: "calc(var(--ex-text-title) - 0.5px)" }}
                      >
                        {source.title}
                      </div>
                      <div data-mobile-slot="meta" style={{ marginTop: 2 }}>
                        {source.subtitle}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={source.enabled}
                    aria-label={gt("切换 {title}", { title: source.title })}
                    data-mobile-slot="toggle"
                    data-on={source.enabled}
                    onClick={() => onToggleSource(source)}
                  >
                    <span data-mobile-slot="toggle-knob" />
                  </button>
                </div>
              ))
            ) : (
              <div data-mobile-slot="paper-card">
                <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
                  {gt("尚未配置外部账号监听订阅。")}
                </div>
              </div>
            )}
          </div>
        </section>

        <section aria-label={gt("本地工作区文件监听")}>
          <div data-mobile-slot="kicker" style={{ padding: "0 4px 10px 4px" }}>
            {gt("本地工作区文件监听")}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {data.workspaceWatchers.length > 0 ? (
              data.workspaceWatchers.map((watcher) => (
                <div
                  key={watcher.id}
                  data-mobile-slot="paper-card"
                  style={{ padding: "14px 16px 4px 16px" }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginBottom: 6,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: "calc(var(--ex-text-title) - 0.5px)",
                        fontWeight: 500,
                        color: "var(--ex-text)",
                      }}
                    >
                      <FolderOpen size={17} style={{ color: "var(--ex-accent)" }} />
                      {watcher.title}
                    </span>
                    <span
                      style={{
                        fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                        fontWeight: 500,
                        color: "var(--ex-accent)",
                      }}
                    >
                      {watcher.enabled ? gt("监听中") : gt("已暂停")}
                    </span>
                  </div>
                  <div
                    style={{
                      fontFamily: "var(--ex-font-mono)",
                      fontSize: "var(--ex-text-ui)",
                      color: "var(--ex-text-muted)",
                      marginBottom: 4,
                    }}
                  >
                    {watcher.subtitle}
                  </div>
                  <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                    <button
                      type="button"
                      onClick={() => onToggleSource(watcher)}
                      style={{
                        minHeight: 48,
                        border: "none",
                        background: "transparent",
                        color: "var(--ex-text-muted)",
                        fontSize: "calc(var(--ex-text-ui) + 0.5px)",
                        fontWeight: 500,
                        padding: "0 8px",
                        cursor: "pointer",
                      }}
                    >
                      {watcher.enabled ? gt("暂停监听") : gt("恢复监听")}
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div data-mobile-slot="paper-card">
                <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
                  {gt("当前无本地工作区文件监听目录。")}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
