import type { ObservationEvent, ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { T, Var, msg, useMessages } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { formatBytes } from "~/ui/formatBytes";
import { Eye, FolderOpen, Plus } from "~/ui/icons";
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

import "./local-workspace-monitoring.css";

interface MonitorHost {
  readonly label: string;
  readonly platform: string | null;
  readonly sample: ReturnType<typeof hostWatchSample>;
}

export function LocalWorkspaceMonitoring({
  host,
  readiness,
  resourceDetailSlot,
  canConfigure,
  projects,
  subscriptions,
  events,
  ports,
  openSource,
  openActivity,
}: {
  readonly host: MonitorHost;
  readonly readiness: "ready" | "loading" | "unavailable";
  readonly canConfigure: boolean;
  readonly resourceDetailSlot?: ReactNode;
  readonly projects: readonly ManagedWatchProject[];
  readonly subscriptions: readonly ObservationSubscription[];
  readonly events: readonly ObservationEvent[];
  readonly ports: WorkspaceWatchPorts | null;
  readonly openSource: (
    subscriptionId: ObservationSubscriptionId,
    event?: ObservationEvent,
  ) => boolean;
  readonly openActivity: (subscriptionId: ObservationSubscriptionId) => boolean;
}) {
  const t = useMessages();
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

  const sample = host.sample;
  return (
    <section
      data-slot="local-workspace-monitoring"
      aria-labelledby="local-workspace-monitoring-heading"
    >
      <div data-slot="local-watch-heading">
        <div>
          <span data-slot="local-watch-kicker">
            <Eye size={14} aria-hidden="true" />
            <T>Files on the connected Host</T>
          </span>
          <h2 id="local-workspace-monitoring-heading">
            <T>Local workspace monitoring</T>
          </h2>
          <p>
            <T>
              Watch registered workspace folders on this Host. External accounts and their
              permissions are separate.
            </T>
          </p>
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
      </div>
      <dl data-slot="local-watch-host">
        <div>
          <dt>
            <T>Current Host</T>
          </dt>
          <dd>{host.label}</dd>
        </div>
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
      {resourceDetailSlot}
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
      {readiness === "ready" && !canConfigure && (
        <p>
          <T>This connection can inspect saved listeners but cannot configure new ones.</T>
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
  );
}
