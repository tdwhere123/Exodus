import {
  ArrowLeft,
  CalendarBlank,
  Envelope,
  FolderOpen,
  GitPullRequest,
  Plus,
  RssSimple,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useGT } from "gt-react";

import type { MobileMonitoringSource, MobileWorkspaceViewData } from "../mobileState";

function renderMonitoringIcon(kind: MobileMonitoringSource["kind"]): ReactNode {
  switch (kind) {
    case "github":
      return <GitPullRequest size={19} data-mobile-part="accent-icon" />;
    case "mail":
      return <Envelope size={19} data-mobile-part="accent-icon" />;
    case "calendar":
      return <CalendarBlank size={19} data-mobile-part="muted-icon" />;
    case "rss":
      return <RssSimple size={19} data-mobile-part="accent-icon" />;
    default:
      return <FolderOpen size={17} data-mobile-part="accent-icon" />;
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
      <header data-mobile-part="header">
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
        <div data-mobile-part="header-title">{gt("环境监听")}</div>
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

      <main data-mobile-slot="linen-stage" data-mobile-part="stage-sheet-scroll">
        <section data-mobile-slot="approval-paper" data-mobile-part="monitoring-hero">
          <div data-mobile-part="row-between-mb">
            <span data-mobile-part="monitoring-hero-title">
              <span data-mobile-part="dot-accent-lg" />
              {gt("主主机监听运行中")}
            </span>
            <span data-mobile-part="monitoring-hero-count">
              {gt("{count} 项活跃", { count: data.activeMonitoringCount })}
            </span>
          </div>
          <p data-mobile-slot="body" data-mobile-part="monitoring-body">
            {gt("只读订阅外部账号与本地工作区变更，触发的通知按来源自动归类并堆叠进首页收件箱。")}
          </p>
        </section>

        <section aria-label={gt("外部账号与订阅源")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-lg">
            {gt("外部账号与订阅源")}
          </div>
          <div data-mobile-part="col-gap-md">
            {data.monitoringSources.length > 0 ? (
              data.monitoringSources.map((source) => (
                <div
                  key={source.id}
                  data-mobile-slot="paper-card"
                  data-mobile-part="monitoring-row"
                >
                  <div data-mobile-part="row-inline-md">
                    {renderMonitoringIcon(source.kind)}
                    <div data-mobile-part="min-w-0">
                      <div data-mobile-slot="title" data-mobile-part="title-compact">
                        {source.title}
                      </div>
                      <div data-mobile-slot="meta" data-mobile-part="mt-xs">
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
                <div data-mobile-slot="body" data-mobile-part="body-compact">
                  {gt("尚未配置外部账号监听订阅。")}
                </div>
              </div>
            )}
          </div>
        </section>

        <section aria-label={gt("本地工作区文件监听")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-lg">
            {gt("本地工作区文件监听")}
          </div>
          <div data-mobile-part="col-gap-md">
            {data.workspaceWatchers.length > 0 ? (
              data.workspaceWatchers.map((watcher) => (
                <div key={watcher.id} data-mobile-slot="paper-card" data-mobile-part="watcher-card">
                  <div data-mobile-part="row-between-mb-sm">
                    <span data-mobile-part="watcher-title">
                      <FolderOpen size={17} data-mobile-part="accent-icon" />
                      {watcher.title}
                    </span>
                    <span data-mobile-part="watcher-state">
                      {watcher.enabled ? gt("监听中") : gt("已暂停")}
                    </span>
                  </div>
                  <div data-mobile-part="watcher-path">{watcher.subtitle}</div>
                  <div data-mobile-part="watcher-actions">
                    <button
                      type="button"
                      data-mobile-part="watcher-toggle-btn"
                      onClick={() => onToggleSource(watcher)}
                    >
                      {watcher.enabled ? gt("暂停监听") : gt("恢复监听")}
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div data-mobile-slot="paper-card">
                <div data-mobile-slot="body" data-mobile-part="body-compact">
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
