import { RegistryContext } from "@effect/atom-react";
import { fromServerClock } from "@exodus/client-runtime/host";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import {
  decodeHostObservationRecord,
  hasCollectionAttempts,
  isHostMemoryCondition,
  type ObservationEvent,
  type ObservationSubscription,
} from "@exodus/contracts/observation";
import { type EnvironmentId, PositiveInt } from "@exodus/contracts/protocol/identity";
import { T, Var, msg, useLocale, useMessages } from "gt-react";
import { type ReactNode, useContext, useEffect, useState } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { MatterEvidenceActions } from "~/domains/work/matter/MatterTimeline";
import type { ViewProps } from "~/space/viewRegistry";
import {
  useExodusPhysicalResourceAdmission,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useDeadlinePassed } from "~/host/overlays/useDeadline";
import { Badge, type BadgeProps } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { readObservationHistory, useObservationSourceCatalog } from "./observationQueries";
import { ObservationFocusedView, useObservationSession } from "./observationFocus";
import {
  bringObservationIntoConversation,
  canShowObservationEvents,
  historyFailureForEvent,
  projectObservationResource,
  type ProjectedObservationResource,
} from "./observationViewModel";

const HISTORY_PAGE_SIZE = PositiveInt.make(20);

function coverageLabel(mode: string, resolve: ReturnType<typeof useMessages>): string {
  switch (mode) {
    case "full_catchup":
      return resolve(msg("Full catch-up"));
    case "latest_snapshot":
      return resolve(msg("Latest snapshot"));
    case "push_stream":
      return resolve(msg("Push stream"));
    case "history_gap":
      return resolve(msg("History gap"));
    default:
      return resolve(msg("Not synced yet"));
  }
}

function subscriptionStatusBadge(
  status: ObservationSubscription["status"],
  resolve: ReturnType<typeof useMessages>,
): { readonly label: string; readonly variant: NonNullable<BadgeProps["variant"]> } {
  switch (status) {
    case "active":
      return { label: resolve(msg("Active")), variant: "success" };
    case "paused":
      return { label: resolve(msg("Paused")), variant: "warning" };
    case "revoked":
      return { label: resolve(msg("Revoked")), variant: "error" };
    case "deleted":
      return { label: resolve(msg("Deleted")), variant: "secondary" };
  }
}

function ObservationMetadataRow({
  label,
  children,
}: {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-(length:--ex-text-caption)">
      <dt className="shrink-0 text-(color:--ex-text-muted)">{label}</dt>
      <dd className="min-w-0 wrap-anywhere text-end text-(color:--ex-text)">{children}</dd>
    </div>
  );
}

function lastCollectionLabel(
  collection: ProjectedObservationResource["collection"],
  resolve: ReturnType<typeof useMessages>,
) {
  if (!collection) return resolve(msg("No check recorded"));
  switch (collection.failure) {
    case "auth_failed":
      return resolve(msg("Access denied"));
    case "rate_limited":
      return resolve(msg("Rate limited"));
    case "invalid_config":
      return resolve(msg("Check the source settings"));
    case "layout_changed":
      return resolve(msg("List updates paused. Check the page and choose new examples."));
    case "unavailable":
      return resolve(msg("Source unavailable"));
    case null:
      return resolve(msg("Check succeeded"));
  }
}

function LatestMemorySample({ since }: { readonly since: string }) {
  const environmentId = usePrimaryEnvironmentId();
  const admission = useExodusPhysicalResourceAdmission(environmentId);
  const sample = admission.status === "ready" ? admission.state?.hostResources : null;
  // A fast push may arrive just before the conservative handshake offset
  // reaches sampledAt. Wake at both edges even if the stream stays quiet.
  const localStart =
    environmentId !== null && sample?.freshness.status === "fresh"
      ? fromServerClock(environmentId, sample.sampledAt)
      : null;
  const started = useDeadlinePassed(localStart);
  const expired = useDeadlinePassed(
    sample && localStart !== null ? localStart + sample.freshness.maxStalenessMs + 1 : null,
  );
  const available =
    sample &&
    started &&
    !expired &&
    sample.provenance.availableMemoryBytes !== "unknown" &&
    sample.measurementScope.memoryDomain !== "unknown" &&
    sample.sampledAt >= Date.parse(since);
  return (
    <ObservationMetadataRow label={<T>Latest host memory sample</T>}>
      {available ? new Date(sample.sampledAt).toISOString() : <T>Unknown</T>}
    </ObservationMetadataRow>
  );
}

function ObservationSubscriptionCard({
  projection,
  supportedModes,
  visible,
}: {
  readonly projection: ProjectedObservationResource;
  readonly supportedModes: readonly string[];
  readonly visible: boolean;
}) {
  const t = useMessages();
  const subscription = projection.subscription;
  const pushSupported = supportedModes.includes("push_stream");

  return (
    <div className="flex flex-col gap-3 rounded-(--ex-radius-card) bg-(--ex-surface) p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-(length:--ex-text-title) font-semibold tracking-(--ex-tracking-title)">
          <T>Observation</T>
        </h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={projection.hasHistoryGap ? "warning" : "secondary"}>
            {coverageLabel(projection.coverageMode, t)}
          </Badge>
          {subscription ? (
            <Badge size="sm" variant={subscriptionStatusBadge(subscription.status, t).variant}>
              {subscriptionStatusBadge(subscription.status, t).label}
            </Badge>
          ) : null}
        </div>
      </div>
      {subscription ? (
        <dl className="divide-y divide-(--ex-border) rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3">
          <ObservationMetadataRow label={<T>Source</T>}>
            <span className="font-mono text-(length:--ex-text-micro)">
              <Var>{subscription.sourceKind}</Var>
            </span>
          </ObservationMetadataRow>
          <ObservationMetadataRow label={<T>Target</T>}>
            <span className="font-mono text-(length:--ex-text-micro)">
              <Var>{subscription.targetKey}</Var>
            </span>
          </ObservationMetadataRow>
          <ObservationMetadataRow label={<T>Coverage</T>}>
            {coverageLabel(projection.coverageMode, t)}
          </ObservationMetadataRow>
          <ObservationMetadataRow label={<T>Linked active rules</T>}>
            {projection.linked?.activeRules ?? t(msg("Unknown"))}
          </ObservationMetadataRow>
          <ObservationMetadataRow label={<T>Unrevoked disclosure grants</T>}>
            {projection.linked?.unrevokedDisclosures ?? t(msg("Unknown"))}
          </ObservationMetadataRow>
          {projection.linked &&
          projection.linked.activeRules > 0 &&
          subscription.status === "active" ? (
            <ObservationMetadataRow label={<T>Pausing this source</T>}>
              <T>Linked rules will stop receiving new updates from this source.</T>
            </ObservationMetadataRow>
          ) : null}
          {hasCollectionAttempts(subscription) ? (
            <>
              <ObservationMetadataRow label={<T>Latest check</T>}>
                {lastCollectionLabel(projection.collection, t)}
                {projection.collection ? (
                  <span className="block tabular-nums">{projection.collection.lastAttemptAt}</span>
                ) : null}
              </ObservationMetadataRow>
              <ObservationMetadataRow label={<T>Last successful sync</T>}>
                {projection.collection?.lastSuccessAt ?? t(msg("Unknown"))}
              </ObservationMetadataRow>
              {projection.collection?.retryAt ? (
                <ObservationMetadataRow label={<T>Retry after</T>}>
                  {projection.collection.retryAt}
                </ObservationMetadataRow>
              ) : null}
            </>
          ) : isHostMemoryCondition(decodeHostObservationRecord(subscription)) ? (
            visible && subscription.status === "active" ? (
              <LatestMemorySample since={subscription.updatedAt} />
            ) : null
          ) : (
            <ObservationMetadataRow label={<T>Last cursor update</T>}>
              {projection.lastSyncAt ?? t(msg("Not synced yet"))}
            </ObservationMetadataRow>
          )}
          <ObservationMetadataRow label={<T>Covered from</T>}>
            <span className="tabular-nums">
              {projection.coveredFromAt ?? t(msg("Not synced yet"))}
            </span>
          </ObservationMetadataRow>
          <ObservationMetadataRow label={<T>Covered through</T>}>
            <span className="tabular-nums">
              {projection.coveredThroughAt ?? t(msg("Not synced yet"))}
            </span>
          </ObservationMetadataRow>
        </dl>
      ) : (
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>This subscription is not in the current projection.</T>
        </p>
      )}
      {pushSupported ? (
        <p
          data-slot="observation-push-capability"
          className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
        >
          <T>
            Push updates are supported. The saved cursor uses the latest snapshot when there is no
            gap.
          </T>
        </p>
      ) : null}
      {supportedModes.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-(length:--ex-text-micro) text-(color:--ex-text-muted)">
          <span>
            <T>Supported coverage:</T>
          </span>
          {supportedModes.map((mode) => (
            <Badge key={mode} size="sm" variant="outline">
              {coverageLabel(mode, t)}
            </Badge>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface HistoryProps {
  readonly historyItems: readonly ObservationEvent[];
  readonly historyStatus: "idle" | "loading" | "ready" | "error";
  readonly historyError: string | null;
  readonly hasNewerPage: boolean;
  readonly hasOlderPage: boolean;
  readonly onNewerPage: () => void;
  readonly onOlderPage: () => void;
  readonly bringNotice: string | null;
  readonly onBringIntoConversation: (event: ObservationEvent) => void;
}

function ObservationHistoryCard({
  evidence,
  historyItems,
  historyStatus,
  historyError,
  hasNewerPage,
  hasOlderPage,
  onNewerPage,
  onOlderPage,
  bringNotice,
  onBringIntoConversation,
}: HistoryProps & {
  readonly evidence: ((event: ObservationEvent) => ReactNode) | undefined;
}) {
  const locale = useLocale();
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  return (
    <section
      data-slot="observation-history"
      className="flex flex-col gap-3 rounded-(--ex-radius-card) bg-(--ex-surface) p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-(length:--ex-text-ui) font-medium">
          <T>Fact history</T>
        </h3>
        {historyStatus !== "idle" && historyItems.length > 0 ? (
          <Badge size="sm" variant="secondary">
            {historyItems.length}
          </Badge>
        ) : null}
      </div>
      {historyStatus === "loading" ? (
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>Loading fact history.</T>
        </p>
      ) : null}
      {historyStatus === "error" ? (
        <p role="alert" className="text-(length:--ex-text-caption) text-(color:--ex-error)">
          {historyError ?? <T>Fact history could not be loaded.</T>}
        </p>
      ) : null}
      {historyStatus === "ready" && historyItems.length === 0 ? (
        <p role="status" className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
          <T>No facts on this page.</T>
        </p>
      ) : null}
      {historyItems.length > 0 ? (
        <ul hidden={historyStatus === "idle"} className="flex flex-col gap-2">
          {historyItems.map((event) => {
            const failure = historyFailureForEvent(event);
            return (
              <li
                key={event.eventId}
                className="flex flex-col items-start gap-2 rounded-(--ex-radius-row) bg-(--ex-surface-subtle) p-3"
              >
                {historyStatus !== "idle" && (
                  <>
                    <div className="flex w-full flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0 wrap-anywhere text-(length:--ex-text-caption) font-medium">
                        {event.summaryTitle}
                      </span>
                      {failure ? (
                        <Badge
                          role="status"
                          size="sm"
                          variant={failure.tag === "auth_failed" ? "error" : "warning"}
                        >
                          {failure.tag === "auth_failed" ? (
                            <T>Sign-in failed</T>
                          ) : (
                            <T>Rate limited</T>
                          )}
                        </Badge>
                      ) : null}
                    </div>
                    {evidence && (
                      <time
                        dateTime={event.occurredAt}
                        className="text-(length:--ex-text-caption) tabular-nums text-(color:--ex-text-muted)"
                      >
                        {time.format(new Date(event.occurredAt))}
                      </time>
                    )}
                    <div className="max-w-full">
                      <Button
                        type="button"
                        size="sm-multiline"
                        variant="secondary"
                        onClick={() => onBringIntoConversation(event)}
                      >
                        <T>Bring into the current conversation</T>
                      </Button>
                    </div>
                  </>
                )}
                {!failure && evidence?.(event)}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--ex-border) pt-3">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!hasOlderPage}
            onClick={onOlderPage}
          >
            <T>Previous page</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!hasNewerPage}
            onClick={onNewerPage}
          >
            <T>Next page</T>
          </Button>
        </div>
        <p className="text-(length:--ex-text-micro) text-(color:--ex-text-muted)">
          <T>Closing this view does not stop the subscription.</T>
        </p>
      </div>
      {bringNotice ? (
        <p
          role="status"
          className="rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3 py-2 text-(length:--ex-text-caption) text-(color:--ex-text)"
        >
          {bringNotice}
        </p>
      ) : null}
    </section>
  );
}

function ObservationCluesCard({
  clues,
}: {
  readonly clues: ProjectedObservationResource["clues"];
}) {
  return (
    <section
      data-slot="observation-clues"
      className="flex flex-col gap-2 rounded-(--ex-radius-card) bg-(--ex-surface) p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-(length:--ex-text-ui) font-medium">
          <T>Linked clues</T>
        </h3>
        <Badge size="sm" variant="secondary">
          {clues.length}
        </Badge>
      </div>
      <p className="text-(length:--ex-text-caption) text-(color:--ex-text-muted)">
        <T>Linked clue only. This link does not grant access.</T>
      </p>
      <ul className="flex flex-col gap-1.5">
        {clues.map((clue) => (
          <li
            key={clue.correlationId}
            className="flex flex-wrap items-center justify-between gap-2 rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3 py-2 text-(length:--ex-text-caption)"
          >
            <span className="min-w-0 wrap-anywhere font-medium text-(color:--ex-text)">
              <Var>{clue.summaryTitle}</Var>
            </span>
            <span className="font-mono text-(length:--ex-text-micro) text-(color:--ex-text-muted)">
              <Var>{clue.targetKind}</Var> · <Var>{clue.targetId}</Var>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

type EvidenceEvent = Pick<ObservationEvent, "eventId" | "sourceRef" | "subscriptionId">;
interface FeedIdentity {
  sessionKey: string;
  version: ObservationSubscription["version"];
  focused: EvidenceEvent | undefined;
}

export function ObservationResourceBody({
  feed,
  visible,
  projection,
  supportedModes,
  checking,
  ...history
}: HistoryProps & {
  readonly checking?: "pending" | "error" | undefined;
  readonly feed?: { environmentId: EnvironmentId; focused: EvidenceEvent | undefined } | undefined;
  readonly visible: boolean;
  readonly projection: ProjectedObservationResource;
  readonly supportedModes: readonly string[];
}) {
  const t = useMessages();
  const subscription = projection.subscription;
  const [selected, setSelected] = useState<ObservationEvent["eventId"] | null>(null);
  const active = history.historyItems.find((event) => event.eventId === selected) ?? feed?.focused;
  function evidence(event: EvidenceEvent) {
    if (!feed) return null;
    const enabled = visible && history.historyStatus !== "idle";
    if (enabled && event.subscriptionId !== subscription?.subscriptionId) return null;
    return active?.eventId === event.eventId ? (
      <MatterEvidenceActions
        key={JSON.stringify([feed.environmentId, event.eventId, event.sourceRef])}
        enabled={enabled}
        environmentId={feed.environmentId}
        source={event.sourceRef}
      />
    ) : enabled ? (
      <Button size="xs" variant="secondary" onClick={() => setSelected(event.eventId)}>
        <T>Related matters</T>
      </Button>
    ) : null;
  }

  return (
    <section
      data-slot="observation-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-y-contain bg-(--ex-canvas) p-4 text-(color:--ex-text) outline-none focus-visible:ring-2 focus-visible:ring-(--ex-focus-ring) focus-visible:ring-inset"
      aria-label={t(msg("Observation"))}
      tabIndex={visible ? 0 : -1}
    >
      {checking === "error" ? (
        <p role="alert">
          <T>Could not check access to this subscription.</T>
        </p>
      ) : checking ? (
        <p role="status">
          <T>Checking access to this subscription…</T>
        </p>
      ) : (
        <ObservationSubscriptionCard
          visible={visible}
          projection={projection}
          supportedModes={supportedModes}
        />
      )}
      {subscription?.ownerKind === "user_private" ? (
        <p
          role="status"
          data-slot="observation-private-source"
          className="rounded-(--ex-radius-card) border border-(--ex-accent)/20 bg-(--ex-accent)/8 p-3 text-(length:--ex-text-caption) text-(color:--ex-text)"
        >
          <T>
            This is a personal source. Viewing it does not grant a Bot access. Grant disclosure
            before an automation can read it.
          </T>
        </p>
      ) : null}
      {projection.hasHistoryGap ? (
        <p
          role="alert"
          data-slot="observation-history-gap"
          className="rounded-(--ex-radius-card) border border-(--ex-warning)/25 bg-(--ex-warning)/10 p-3 text-(length:--ex-text-caption) text-(color:--ex-text)"
        >
          <T>
            History gap: <Var>{projection.gapReason ?? t(msg("History gap"))}</Var>
          </T>
        </p>
      ) : null}
      {projection.failure ? (
        <p
          role="alert"
          data-slot="observation-collector-error"
          className="rounded-(--ex-radius-card) border border-(--ex-error)/25 bg-(--ex-error)/10 p-3 text-(length:--ex-text-caption) text-(color:--ex-error)"
        >
          {projection.failure.tag === "auth_failed" ? <T>Sign-in failed</T> : <T>Rate limited</T>}
          {projection.failure.reason ? (
            <>
              {": "}
              <Var>{projection.failure.reason}</Var>
            </>
          ) : null}
        </p>
      ) : null}
      {projection.focusedTitle || feed?.focused ? (
        <div
          hidden={!projection.focusedTitle}
          className="rounded-(--ex-radius-card) bg-(--ex-surface) px-4 py-3 text-(length:--ex-text-caption)"
        >
          {projection.focusedTitle && (
            <T>
              Focused event: <Var>{projection.focusedTitle}</Var>
            </T>
          )}
          {feed?.focused && evidence(feed.focused)}
        </div>
      ) : null}
      {projection.intervals.length > 0 ? (
        <ul
          className="flex flex-col gap-1.5 rounded-(--ex-radius-card) bg-(--ex-surface) p-4 text-(length:--ex-text-caption)"
          data-slot="observation-coverage-intervals"
        >
          {projection.intervals.map((interval) => (
            <li
              key={interval.key}
              className="flex flex-wrap items-center justify-between gap-2 rounded-(--ex-radius-row) bg-(--ex-surface-subtle) px-3 py-1.5"
            >
              <Badge size="sm" variant={interval.gapReason ? "warning" : "secondary"}>
                {coverageLabel(interval.mode, t)}
              </Badge>
              {interval.gapReason ? (
                <span className="min-w-0 wrap-anywhere text-(color:--ex-text-muted)">
                  {interval.gapReason}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {projection.clues.length > 0 ? <ObservationCluesCard clues={projection.clues} /> : null}
      <ObservationHistoryCard
        evidence={
          feed
            ? (event) => (event.eventId === feed.focused?.eventId ? null : evidence(event))
            : undefined
        }
        {...history}
      />
    </section>
  );
}

export default function ObservationResourceView(props: ViewProps<"observation">) {
  return props.resource.sourceRevision === undefined ? (
    <ObservationHistory key={props.resource.subscriptionId} {...props} />
  ) : (
    <ObservationFocusedView {...props} />
  );
}

function ObservationHistory({ resource, visible }: ViewProps<"observation">) {
  const { environmentId, generation, session } = useObservationSession();
  const connected = session !== null && generation !== 0;
  const projectionState = useExodusObservationProjection(
    connected ? environmentId : null,
    undefined,
    [
      "subscriptions",
      "cursors",
      "coverageIntervals",
      "events",
      "correlations",
      "rules",
      "disclosureGrants",
    ],
  );
  const ready = connected && projectionState.status === "ready";
  const catalog = useObservationSourceCatalog(visible && ready);
  const projection = projectObservationResource(
    ready ? projectionState : { ...projectionState, state: emptyObservationProjectionState },
    resource.subscriptionId,
    resource.eventId,
  );
  const supportedModes =
    catalog.sources?.find((entry) => entry.kind === projection.subscription?.sourceKind)
      ?.supportedCoverageModes ?? [];
  const readable = canShowObservationEvents(projectionState.status, projection.subscription);
  const focused = resource.eventId ? projectionState.state.events[resource.eventId] : undefined;
  // Only a confirmed projection can replace the Feed identity. Never retain its summary.
  const sessionKey = JSON.stringify([environmentId, generation]);
  const [previous, setPrevious] = useState<FeedIdentity | null>(null);
  const feed =
    connected && !ready && previous?.sessionKey === sessionKey
      ? previous
      : readable && projection.subscription?.sourceKind === "external.news"
        ? {
            sessionKey,
            version: projection.subscription.version,
            focused:
              focused?.subscriptionId === resource.subscriptionId
                ? {
                    eventId: focused.eventId,
                    subscriptionId: focused.subscriptionId,
                    sourceRef: focused.sourceRef,
                  }
                : undefined,
          }
        : null;
  if (
    previous?.sessionKey !== feed?.sessionKey ||
    previous?.version !== feed?.version ||
    previous?.focused?.eventId !== feed?.focused?.eventId ||
    previous?.focused?.sourceRef.sourceId !== feed?.focused?.sourceRef.sourceId ||
    previous?.focused?.sourceRef.revision !== feed?.focused?.sourceRef.revision
  ) {
    setPrevious(feed);
  }
  return (
    <ObservationHistoryPages
      key={JSON.stringify([sessionKey, feed?.version ?? readable])}
      environmentId={environmentId}
      readable={readable}
      checking={ready ? undefined : projectionState.status === "error" ? "error" : "pending"}
      feed={feed}
      resource={resource}
      visible={visible}
      projection={projection}
      supportedModes={supportedModes}
    />
  );
}

function ObservationHistoryPages({
  environmentId,
  resource,
  visible,
  projection,
  supportedModes,
  readable,
  checking,
  feed,
}: Pick<ViewProps<"observation">, "resource" | "visible"> & {
  environmentId: EnvironmentId | null;
  projection: ProjectedObservationResource;
  supportedModes: readonly string[];
  readable: boolean;
  checking: "pending" | "error" | undefined;
  feed: FeedIdentity | null;
}) {
  const t = useMessages();
  const registry = useContext(RegistryContext);
  const [pages, setPages] = useState<readonly (string | null)[]>([null]);
  const [pageIndex, setPageIndex] = useState(0);
  const [result, setResult] = useState<{
    readonly key: string;
    readonly status: "ready" | "error";
    readonly items: readonly ObservationEvent[];
    readonly nextCursor: string | null;
  } | null>(null);
  const [bringNotice, setBringNotice] = useState<string | null>(null);
  const cursor = pages[pageIndex] ?? null;
  const requestKey = JSON.stringify([cursor, feed?.version ?? projection.subscription?.version]);
  const current = result?.key === requestKey ? result : null;
  const canRead = readable && visible && environmentId !== null && registry != null;
  const historyStatus = !canRead ? "idle" : (current?.status ?? "loading");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- aborts and replaces the history read while this view is mounted
  useEffect(() => {
    if (!canRead) return;
    const controller = new AbortController();
    const key = requestKey;
    void runAtomCommand(
      registry,
      readObservationHistory,
      {
        environmentId,
        input: {
          kind: "events",
          subscriptionId: resource.subscriptionId,
          limit: HISTORY_PAGE_SIZE,
          ...(cursor === null ? {} : { after: cursor }),
        },
      },
      {
        label: "observation-history",
        reportFailure: false,
        reportDefect: false,
        signal: controller.signal,
      },
    ).then((response) => {
      if (controller.signal.aborted) return;
      if (response._tag === "Failure" || response.value.kind !== "events") {
        setResult({ key, status: "error", items: [], nextCursor: null });
        return;
      }
      setResult({
        key,
        status: "ready",
        items: response.value.items,
        nextCursor: response.value.nextCursor,
      });
    });
    return () => controller.abort();
  }, [canRead, requestKey, environmentId, registry, resource.subscriptionId, cursor]);

  return (
    <ObservationResourceBody
      key={resource.eventId}
      checking={checking}
      feed={feed && environmentId ? { environmentId, focused: feed.focused } : undefined}
      visible={visible}
      projection={projection}
      supportedModes={supportedModes}
      historyItems={canRead || feed ? (current?.items ?? []) : []}
      historyStatus={historyStatus}
      historyError={null}
      hasOlderPage={canRead && pageIndex > 0}
      hasNewerPage={canRead && current?.nextCursor != null}
      onOlderPage={() => setPageIndex((index) => Math.max(0, index - 1))}
      onNewerPage={() => {
        const nextCursor = current?.nextCursor;
        if (nextCursor == null) return;
        setPages((existing) => {
          const next = existing.slice(0, pageIndex + 1);
          next.push(nextCursor);
          return next;
        });
        setPageIndex((index) => index + 1);
      }}
      bringNotice={canRead ? bringNotice : null}
      onBringIntoConversation={(event) => {
        const result = bringObservationIntoConversation(defaultInteractionTargetStore, {
          subscriptionId: event.subscriptionId,
          eventId: event.eventId,
          label: event.summaryTitle,
          excerpt: event.summaryTitle,
        });
        setBringNotice(
          result.inserted
            ? t(msg("Added to the current conversation draft."))
            : t(msg("Choose a conversation before bringing a fact into the draft.")),
        );
      }}
    />
  );
}
