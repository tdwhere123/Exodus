import type { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { T, Var, msg, useMessages } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";

import { formatBytes } from "~/ui/formatBytes";
import { CaretDown, FolderOpen, Plus } from "~/ui/icons";
import { Button, InlineButton } from "~/ui/primitives/button";
import { WorkspaceWatchEditor } from "./WorkspaceWatchEditor";
import { WatchTimestamp, WorkspaceWatchReadback } from "./WorkspaceWatchReadback";
import {
  confirmLocalWatchSave,
  hostWatchSample,
  isWorkspaceWatch,
  makeLocalWatchPauseChange,
  workspaceWatchDraft,
  type ManagedWatchProject,
  type WorkspaceWatchPorts,
} from "./workspaceWatchModel";

import { formatSourceKindLabel } from "../connected/automationDisplayHelpers";
import "./local-workspace-monitoring.css";
import "./monitoring-overview.css";

interface MonitorHost {
  readonly label: string;
  readonly platform: string | null;
  readonly sample: ReturnType<typeof hostWatchSample>;
}

export function LocalWorkspaceMonitoring({
  host,
  readiness,
  resourceTrendSlot,
  diagnosticsSlot,
  canConfigure,
  projects,
  subscriptions,
  events,
  ports,
  openSource,
  openActivity,
  renderActions,
}: {
  readonly host: MonitorHost;
  readonly readiness: "ready" | "loading" | "syncing" | "unavailable";
  readonly canConfigure: boolean;
  readonly resourceTrendSlot?: ReactNode;
  readonly diagnosticsSlot?: ReactNode;
  readonly projects: readonly ManagedWatchProject[];
  readonly subscriptions: readonly ObservationSubscription[];
  readonly events: readonly ObservationEvent[];
  readonly ports: WorkspaceWatchPorts | null;
  readonly openSource: (
    subscriptionId: ObservationSubscriptionId,
    event?: ObservationEvent,
  ) => boolean;
  readonly openActivity: (subscriptionId: ObservationSubscriptionId) => boolean;
  readonly renderActions?: ((subscription: ObservationSubscription) => ReactNode) | undefined;
}) {
  const t = useMessages();
  const filesHeadingId = useId();
  const readOnlyHelpId = useId();
  const readOnly = readiness === "ready" && !canConfigure;
  const [focusedId, setFocusedId] = useState<ObservationSubscriptionId | null>(null);
  const [lastSaved, setLastSaved] = useState<ObservationSubscription | null>(null);
  const [editor, setEditor] = useState<"new" | ObservationSubscription | null>(null);
  const [notice, setNotice] = useState<"saved" | "paused" | "resume_requested" | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changing = useRef(false);
  const projected = subscriptions.filter(isWorkspaceWatch);
  const savedProjection = lastSaved
    ? subscriptions.find((row) => row.subscriptionId === lastSaved.subscriptionId)
    : null;
  const items =
    lastSaved && (!savedProjection || savedProjection.version < lastSaved.version)
      ? [lastSaved, ...projected.filter((row) => row.subscriptionId !== lastSaved.subscriptionId)]
      : projected;
  const focused = items.find((row) => row.subscriptionId === focusedId) ?? null;
  const writable = readiness === "ready" && ports !== null && canConfigure;
  const mayEditFocused = Boolean(
    focused?.ownerKind === "project" && projects.some(({ id }) => id === focused.projectId),
  );

  function acceptSaved(value: ObservationSubscription, reason: NonNullable<typeof notice>) {
    setLastSaved(value);
    setEditor(null);
    setFocusedId(value.subscriptionId);
    setNotice(reason);
    setFailure(null);
  }
  async function changePause() {
    if (!ports || !focused || !writable || changing.current) return;
    const pause = focused.status === "active";
    const command = makeLocalWatchPauseChange(focused, pause);
    changing.current = true;
    setFailure(null);
    setNotice(null);
    setBusy(true);
    const result = await confirmLocalWatchSave(ports, command);
    changing.current = false;
    setBusy(false);
    if ("subscription" in result)
      acceptSaved(result.subscription, pause ? "paused" : "resume_requested");
    else
      setFailure(
        "error" in result
          ? result.error
          : t(msg("The Host did not confirm the save. Check subscriptions before retrying.")),
      );
  }

  return (
    <section
      data-slot="local-workspace-monitoring"
      aria-label={t(msg("Local workspace monitoring"))}
    >
      <div data-slot="monitoring-overview">
        <MonitorHostSummary host={host} />
        <SourceSummary
          subscriptions={readiness === "ready" || readiness === "syncing" ? subscriptions : null}
          events={events}
          onOpen={(id) => {
            if (!openSource(id))
              setFailure(t(msg("Could not open this source in the current workspace.")));
          }}
        />
      </div>
      {resourceTrendSlot}
      <section
        data-slot="local-watch-files"
        aria-labelledby={filesHeadingId}
        aria-describedby={readOnly ? readOnlyHelpId : undefined}
      >
        <header data-slot="local-watch-heading">
          <div>
            <h2 id={filesHeadingId}>
              <T>File listeners</T>
            </h2>
            {readOnly ? (
              <span data-slot="local-watch-access">
                <T>Read-only</T>
              </span>
            ) : null}
          </div>
          {editor === null && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={!writable || !projects.length || busy}
              onClick={() => {
                setEditor("new");
                setNotice(null);
                setFailure(null);
              }}
            >
              <Plus size={13} aria-hidden="true" />
              <T>Add listener</T>
            </Button>
          )}
        </header>
        {readOnly && (
          <p id={readOnlyHelpId}>
            {t(msg("This connection can inspect saved listeners but cannot configure new ones."))}
          </p>
        )}
        {readiness === "unavailable" && (
          <p role="status">
            <T>Monitoring setup is unavailable on this connection.</T>
          </p>
        )}
        {readiness === "loading" && (
          <p role="status">
            <T>Loading workspace monitoring on this Host…</T>
          </p>
        )}
        {readiness === "syncing" && (
          <p role="status">
            <T>Syncing workspace monitoring on this Host…</T>
          </p>
        )}
        {writable && !projects.length && (
          <p>
            <T>Register a project on this Host before adding a listener.</T>
          </p>
        )}
        {notice && (
          <p role="status" data-slot="local-watch-save-notice">
            {notice === "saved" ? (
              <T>Configuration saved. The listener is checked separately.</T>
            ) : notice === "paused" ? (
              <T>Pause saved. Check the listener below.</T>
            ) : (
              <T>Resume saved. Check the listener below.</T>
            )}
          </p>
        )}
        {failure && (
          <p data-slot="local-watch-error" role="alert">
            {failure}
          </p>
        )}
        {editor && ports && writable ? (
          <WorkspaceWatchEditor
            key={editor === "new" ? "new" : `${editor.subscriptionId}:${editor.version}`}
            projects={projects}
            ports={ports}
            subscription={editor === "new" ? null : editor}
            onSave={(saved) => acceptSaved(saved, "saved")}
            onCancel={() => setEditor(null)}
          />
        ) : (
          <>
            {items.length ? (
              <ul
                data-slot="local-watch-subscriptions"
                aria-label={t(msg("Saved workspace listeners"))}
              >
                {items.map((entry) => {
                  const draft = workspaceWatchDraft(entry);
                  const project = projects.find(({ id }) => id === draft.project);
                  return (
                    <li key={entry.subscriptionId}>
                      <button
                        type="button"
                        aria-pressed={entry.subscriptionId === focusedId}
                        onClick={() => {
                          setFocusedId(entry.subscriptionId);
                          setNotice(null);
                          setFailure(null);
                        }}
                      >
                        <FolderOpen size={15} aria-hidden="true" />
                        <span>
                          {project?.title ?? <T>Saved workspace</T>}
                          <small>{draft.directory || <T>Project root</T>}</small>
                        </span>
                        <small>
                          {entry.status === "paused" ? (
                            <T>Paused configuration</T>
                          ) : (
                            <T>Saved configuration</T>
                          )}
                        </small>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              readiness === "ready" && (
                <p>
                  <T>No workspace listeners saved on this Host.</T>
                </p>
              )
            )}
            {focused && ports && (
              <div data-slot="local-watch-detail">
                <div data-slot="local-watch-actions">
                  <InlineButton
                    onClick={() => {
                      if (!openSource(focused.subscriptionId))
                        setFailure(t(msg("Could not open this source in the current workspace.")));
                    }}
                  >
                    <T>Open source</T>
                  </InlineButton>
                  {mayEditFocused && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      disabled={!writable || busy}
                      onClick={() => {
                        setEditor(focused);
                        setNotice(null);
                      }}
                    >
                      <T>Edit configuration</T>
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={!writable || busy}
                    onClick={() => void changePause()}
                  >
                    {focused.status === "paused" ? <T>Resume listener</T> : <T>Pause listener</T>}
                  </Button>
                </div>
                {mayEditFocused && writable && renderActions?.(focused)}
                <WorkspaceWatchReadback
                  key={`${focused.subscriptionId}:${focused.version}`}
                  subscription={focused}
                  readStatus={ports.status}
                  events={events}
                  canRestart={writable && focused.status === "active"}
                  onOpenEvent={(event) => openSource(focused.subscriptionId, event)}
                  onOpenActivity={() => openActivity(focused.subscriptionId)}
                />
              </div>
            )}
          </>
        )}
      </section>
      {diagnosticsSlot ? (
        <footer data-slot="local-watch-diagnostics">{diagnosticsSlot}</footer>
      ) : null}
    </section>
  );
}

function ResourceDial({ fraction }: { fraction: number | null }) {
  if (fraction === null) return null;
  return (
    <svg
      viewBox="0 0 36 36"
      width="38"
      height="38"
      fill="none"
      strokeWidth="3.5"
      aria-hidden="true"
    >
      <circle cx="18" cy="18" r="15" stroke="currentColor" opacity=".13" />
      <circle
        cx="18"
        cy="18"
        r="15"
        pathLength="1"
        transform="rotate(-90 18 18)"
        stroke="currentColor"
        strokeDasharray={`${fraction} 1`}
      />
    </svg>
  );
}

function MonitorHostSummary({ host }: { readonly host: MonitorHost }) {
  const { sample } = host;
  const memoryFraction =
    sample?.total && sample.available !== null && sample.available <= sample.total
      ? sample.available / sample.total
      : null;
  return (
    <details data-slot="local-watch-host-details">
      <summary data-slot="local-watch-host-line">
        <span data-slot="local-watch-host-identity">
          <span>
            <T>Current Host</T>
          </span>
          <strong>{host.label}</strong>
        </span>
        <span data-slot="local-watch-disclosure-label">
          <T>Host details</T>
          <CaretDown size={12} aria-hidden="true" />
        </span>
        <span data-slot="monitoring-readings">
          <span>
            <ResourceDial fraction={sample?.cpu ?? null} />
            <T>CPU</T>
            <strong>
              {sample?.cpu == null ? <T>Unknown</T> : (sample.cpu * 100).toFixed(1) + "%"}
            </strong>
          </span>
          <span>
            <ResourceDial fraction={memoryFraction} />
            <T>Available memory</T>
            <strong>
              {sample?.available == null ? <T>Unknown</T> : formatBytes(sample.available)}
            </strong>
          </span>
          {sample?.stale && (
            <span>
              <T>Stale</T>
            </span>
          )}
        </span>
      </summary>
      <div data-slot="local-watch-host-facts">
        <dl data-slot="local-watch-host">
          <div>
            <dt>
              <T>Host platform</T>
            </dt>
            <dd>{host.platform ?? <T>Unknown</T>}</dd>
          </div>
          <div>
            <dt>
              <T>Measurement scope</T>
            </dt>
            <dd>
              {sample?.scope === "cgroup_and_host" ? (
                <T>Host and cgroup</T>
              ) : sample?.scope === "host_only" ? (
                <T>Host only</T>
              ) : (
                <T>Unknown</T>
              )}
            </dd>
          </div>
        </dl>
        {sample ? (
          <div data-slot="local-watch-sample">
            <span>
              <T>
                Host sample at{" "}
                <Var>
                  <WatchTimestamp value={sample.sampledAt} />
                </Var>
              </T>
              {sample.stale && (
                <>
                  {" "}
                  · <T>Stale</T>
                </>
              )}
            </span>
            {sample.disk.state === "measured" && (
              <span>
                <T>Disk available</T> · {formatBytes(sample.disk.bytes)}
              </span>
            )}
            {sample.available !== null && (
              <span>
                <T>
                  Available memory: <Var>{formatBytes(sample.available)}</Var>
                </T>
              </span>
            )}
            {sample.cpu !== null && (
              <span>
                <T>
                  CPU: <Var>{(sample.cpu * 100).toFixed(1)}%</Var>
                </T>
              </span>
            )}
          </div>
        ) : (
          <p data-slot="local-watch-sample">
            <T>No measured Host sample available.</T>
          </p>
        )}
      </div>
    </details>
  );
}

function SourceSummary({
  subscriptions,
  events,
  onOpen,
}: {
  subscriptions: readonly ObservationSubscription[] | null;
  events: readonly ObservationEvent[];
  onOpen: (id: ObservationSubscriptionId) => void;
}) {
  const t = useMessages();
  const current = subscriptions?.filter(
    (row) => row.status === "active" || row.status === "paused",
  );
  const active = current?.filter((row) => row.status === "active").length;
  const counts = new Map<ObservationSubscriptionId, number>();
  for (const event of events)
    counts.set(event.subscriptionId, (counts.get(event.subscriptionId) ?? 0) + 1);
  return (
    <details>
      <summary data-slot="local-watch-host-line">
        <strong>
          <T>Observation subscriptions</T>
        </strong>
        <span data-slot="local-watch-disclosure-label">
          <T>Source details</T>
          <CaretDown size={12} aria-hidden="true" />
        </span>
        <span data-slot="monitoring-readings">
          <span>
            <T>Active</T>
            <strong>{active ?? <T>Unknown</T>}</strong>
          </span>
          <span>
            <T>Paused</T>
            <strong>
              {current && active !== undefined ? current.length - active : <T>Unknown</T>}
            </strong>
          </span>
          <span>
            <T>Loaded events</T>
            <strong>
              {current ? (
                current.reduce((sum, row) => sum + (counts.get(row.subscriptionId) ?? 0), 0)
              ) : (
                <T>Unknown</T>
              )}
            </strong>
          </span>
        </span>
      </summary>
      <div data-slot="local-watch-host-facts">
        {!current ? (
          <T>Source details unavailable.</T>
        ) : !current.length ? (
          <T>No active observation subscriptions.</T>
        ) : (
          current.map((row) => (
            <div data-slot="local-watch-row" key={row.subscriptionId}>
              <InlineButton onClick={() => onOpen(row.subscriptionId)}>
                {formatSourceKindLabel(row.sourceKind, t)} ·{" "}
                <WatchTimestamp value={row.updatedAt} />
              </InlineButton>
              <span>
                {row.status === "active" ? <T>Active</T> : <T>Paused</T>} · <T>Loaded events</T>{" "}
                {counts.get(row.subscriptionId) ?? 0}
              </span>
            </div>
          ))
        )}
      </div>
    </details>
  );
}
