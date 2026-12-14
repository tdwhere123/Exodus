import type {
  ObservationEvent,
  ObservationSubscription,
  WorkspaceFileWatchStatusResponse,
} from "@exodus/contracts/observation";
import { T, Var, msg, useLocale, useMessages } from "gt-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { InlineButton } from "~/ui/primitives/button";
import { WATCH_FAILURE_LABELS, type WorkspaceWatchPorts } from "./workspaceWatchModel";

export function WatchTimestamp({ value }: { readonly value: number | string }) {
  const locale = useLocale();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <T>Unknown</T>;
  return (
    <time dateTime={date.toISOString()}>
      {new Intl.DateTimeFormat(locale, {
        dateStyle: "short",
        timeStyle: "medium",
      }).format(date)}
    </time>
  );
}

const WATCH_STATE_LABELS = {
  waiting: msg("Waiting for the listener"),
  watching: msg("Listener installed"),
  failed: msg("Listener not running"),
  paused: msg("Listening paused"),
  unavailable: msg("Listener status unavailable"),
} satisfies Record<WorkspaceFileWatchStatusResponse["state"], ReturnType<typeof msg>>;

interface ReadbackResult {
  readonly checkedAt: number;
  readonly revision: number;
  readonly awaitingVersion: boolean;
  readonly result: WorkspaceFileWatchStatusResponse | null;
}

/** Callers key this panel by Host, subscription and version. A pending read replaces old status. */
export function WorkspaceWatchReadback({
  subscription,
  readStatus,
  events,
  canRestart,
  onOpenEvent,
  onOpenActivity,
}: {
  readonly subscription: ObservationSubscription;
  readonly readStatus: WorkspaceWatchPorts["status"];
  readonly events: readonly ObservationEvent[];
  readonly canRestart: boolean;
  readonly onOpenEvent: (event: ObservationEvent) => boolean;
  readonly onOpenActivity: () => boolean;
}) {
  const t = useMessages();
  const read = useStableCallback(readStatus);
  const [revision, setRevision] = useState(0);
  const [lastReadback, setReadback] = useState<ReadbackResult | null>(null);
  const readback = lastReadback?.revision === revision ? lastReadback : null;
  const [navigationFailed, setNavigationFailed] = useState(false);
  const { subscriptionId, version } = subscription;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- read current installation asynchronously; bound waiting checks to this mounted subscription version
  useEffect(() => {
    const abort = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    async function getStatus() {
      tries += 1;
      const result = await read(subscriptionId, abort.signal).catch(() => null);
      if (abort.signal.aborted) return;
      const matching = result?.subscriptionVersion === version;
      // No receipt or a different version cannot certify the saved configuration.
      const verified = matching ? result : null;
      setReadback({
        checkedAt: Date.now(),
        revision,
        awaitingVersion: result?.subscriptionVersion != null && !matching,
        result: verified,
      });
      if (result !== null && tries < 2 && (!matching || result.state === "waiting")) {
        retry = setTimeout(getStatus, 1_500);
      }
    }
    void getStatus();
    return () => {
      abort.abort();
      if (retry !== undefined) clearTimeout(retry);
    };
  }, [read, revision, subscriptionId, version]);

  const checked = readback?.result ?? null;
  const state =
    checked?.state ?? (readback ? (readback.awaitingVersion ? "waiting" : "unavailable") : null);
  const lastFact = events
    .filter((event) => event.subscriptionId === subscriptionId)
    .toSorted((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];

  return (
    <div data-slot="local-watch-readback" data-state={state ?? "checking"}>
      <div data-slot="local-watch-row">
        <div>
          <strong role="status">
            {state === null ? <T>Checking the listener</T> : t(WATCH_STATE_LABELS[state])}
          </strong>
          {readback && (
            <small>
              <T>
                Checked at{" "}
                <Var>
                  <WatchTimestamp value={readback.checkedAt} />
                </Var>
              </T>
            </small>
          )}
        </div>
        <InlineButton
          onClick={() => {
            setReadback(null);
            setRevision((value) => value + 1);
          }}
        >
          <T>Check status</T>
        </InlineButton>
      </div>
      {checked?.failure && <p>{t(WATCH_FAILURE_LABELS[checked.failure])}</p>}
      {checked?.failure === "watch_unavailable" && canRestart && (
        <p>
          <T>Pause, then resume this listener to try again.</T>
        </p>
      )}
      {checked?.state === "watching" && (
        <p>
          <T>The listener waits for changes in the selected folder.</T>
        </p>
      )}
      {checked?.mount === "directory_only" && (
        <p>
          <T>Only this directory is watched. Subfolders are not covered.</T>
        </p>
      )}
      {checked?.coverage && (
        <p>
          <T>
            Coverage last synced{" "}
            <Var>
              <WatchTimestamp value={checked.coverage.syncedAt} />
            </Var>
          </T>
        </p>
      )}
      {checked?.coverage?.historyGap && (
        <p data-slot="local-watch-coverage-note">
          <T>
            History gap detected{" "}
            <Var>
              <WatchTimestamp value={checked.coverage.historyGap.detectedAt} />
            </Var>
            . Earlier file changes may be missing.
          </T>
        </p>
      )}
      <div data-slot="local-watch-events">
        <div>
          <span>
            <T>Latest recorded file event</T>
          </span>
          {lastFact ? (
            <span>
              <InlineButton onClick={() => setNavigationFailed(!onOpenEvent(lastFact))}>
                {lastFact.summaryTitle}
              </InlineButton>
              <small>
                <WatchTimestamp value={lastFact.occurredAt} />
              </small>
            </span>
          ) : (
            <small>
              <T>No recent file event in this view.</T>
            </small>
          )}
        </div>
        <InlineButton onClick={() => setNavigationFailed(!onOpenActivity())}>
          <T>Open in Activity</T>
        </InlineButton>
      </div>
      {navigationFailed && (
        <p role="alert">
          <T>Could not open this source in the current workspace.</T>
        </p>
      )}
    </div>
  );
}
