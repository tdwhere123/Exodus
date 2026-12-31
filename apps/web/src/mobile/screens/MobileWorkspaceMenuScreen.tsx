import {
  Archive,
  BellRinging,
  CaretDown,
  CaretRight,
  FolderOpen,
  GearSix,
  MagnifyingGlass,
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
  const projectMeta = data.activeProjectName ?? gt("{count} 个项目", { count: data.projectCount });
  const workspaceMeta = data.activeProjectName
    ? `${data.hostStatusLabel} · ${data.activeProjectName}`
    : data.hostStatusLabel;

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
      meta: projectMeta,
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
      <header data-mobile-part="header">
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
        <div data-mobile-part="wordmark-wrap">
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
          {gt("工作区")}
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
          {gt("系统与偏好")}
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
                  {gt("环境监听")}
                </div>
                <div data-mobile-slot="meta">
                  {gt("邮件、PR 与文件监听 · {count} 项运行中", {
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
                  {gt("设置")}
                </div>
                <div data-mobile-slot="meta">{gt("账号、外观、模型、监听与设备")}</div>
              </div>
            </div>
            <CaretRight size={15} data-mobile-part="muted-icon" />
          </button>
        </div>
      </main>
    </div>
  );
}
