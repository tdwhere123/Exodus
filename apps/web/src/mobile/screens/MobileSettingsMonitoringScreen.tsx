import {
  ArrowLeft,
  CalendarBlank,
  Envelope,
  FolderOpen,
  GitPullRequest,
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
  const current = data.hostConnectionState === "connected" && data.monitoringStatus === "ready";
  const statusLabel =
    data.hostConnectionState !== "connected"
      ? gt("Host disconnected; monitoring status is unconfirmed")
      : data.monitoringStatus === "error"
        ? gt("Could not load monitoring status")
        : data.monitoringStatus !== "ready"
          ? gt("Syncing monitoring status…")
          : data.activeMonitoringCount > 0
            ? gt("Monitoring subscriptions enabled")
            : gt("No monitoring subscriptions enabled");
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
          aria-label={gt("Back to settings")}
          onClick={onBack}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} />
          </span>
        </button>
        <div data-mobile-part="header-title">{gt("Environment monitoring")}</div>
        <span />
      </header>

      <main data-mobile-slot="linen-stage" data-mobile-part="stage-sheet-scroll">
        <section data-mobile-slot="approval-paper" data-mobile-part="monitoring-hero">
          <div data-mobile-part="row-between-mb">
            <span data-mobile-part="monitoring-hero-title">
              <span
                data-mobile-part={
                  current && data.activeMonitoringCount > 0 ? "dot-accent-lg" : "dot-muted"
                }
              />
              {statusLabel}
            </span>
            <span data-mobile-part="monitoring-hero-count">
              {current
                ? gt("{count} enabled", { count: data.activeMonitoringCount })
                : gt("Status unconfirmed")}
            </span>
          </div>
          <p data-mobile-slot="body" data-mobile-part="monitoring-body">
            {gt(
              "These are the host's configured subscriptions. Add sources on desktop; notifications are grouped by source in the inbox.",
            )}
          </p>
        </section>

        <section aria-label={gt("External accounts and subscriptions")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-lg">
            {gt("External accounts and subscriptions")}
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
                    disabled={!current || source.version === null}
                    aria-label={gt("Toggle {title}", { title: source.title })}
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
                  {current
                    ? gt("No external account monitoring subscriptions configured.")
                    : gt("Connect and sync the host to view subscriptions.")}
                </div>
              </div>
            )}
          </div>
        </section>

        <section aria-label={gt("Local workspace file monitoring")}>
          <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-lg">
            {gt("Local workspace file monitoring")}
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
                      {!current
                        ? gt("Status unconfirmed")
                        : watcher.enabled
                          ? gt("Enabled")
                          : gt("Paused")}
                    </span>
                  </div>
                  <div data-mobile-part="watcher-path">{watcher.subtitle}</div>
                  <div data-mobile-part="watcher-actions">
                    <button
                      type="button"
                      data-mobile-part="watcher-toggle-btn"
                      disabled={!current || watcher.version === null}
                      onClick={() => onToggleSource(watcher)}
                    >
                      {watcher.enabled ? gt("Pause monitoring") : gt("Resume monitoring")}
                    </button>
                  </div>
                </div>
              ))
            ) : (
              <div data-mobile-slot="paper-card">
                <div data-mobile-slot="body" data-mobile-part="body-compact">
                  {current
                    ? gt("No local workspace folders are being monitored.")
                    : gt("Connect and sync the host to view file watchers.")}
                </div>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
