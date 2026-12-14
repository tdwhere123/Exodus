import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import type { ObservationEvent } from "@exodus/contracts/observation";
import { PositiveInt } from "@exodus/contracts/protocol/identity";
import { T, Var, msg, useMessages } from "gt-react";
import { useContext, useEffect, useState } from "react";

import { defaultInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import type { ViewProps } from "~/space/viewRegistry";
import { useExodusObservationProjection } from "~/environments/exodus";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { Button } from "~/ui/primitives/button";
import { readObservationHistory, useObservationSourceCatalog } from "./observationQueries";
import { ObservationFocusedView } from "./observationFocus";
import {
  bringObservationIntoConversation,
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

export function ObservationResourceBody({
  visible,
  projection,
  supportedModes,
  historyItems,
  historyStatus,
  historyError,
  hasNewerPage,
  hasOlderPage,
  onNewerPage,
  onOlderPage,
  bringNotice,
  onBringIntoConversation,
}: {
  readonly visible: boolean;
  readonly projection: ProjectedObservationResource;
  readonly supportedModes: readonly string[];
  readonly historyItems: readonly ObservationEvent[];
  readonly historyStatus: "idle" | "loading" | "ready" | "error";
  readonly historyError: string | null;
  readonly hasNewerPage: boolean;
  readonly hasOlderPage: boolean;
  readonly onNewerPage: () => void;
  readonly onOlderPage: () => void;
  readonly bringNotice: string | null;
  readonly onBringIntoConversation: (event: ObservationEvent) => void;
}) {
  const t = useMessages();
  const subscription = projection.subscription;
  const pushSupported = supportedModes.includes("push_stream");

  return (
    <section
      data-slot="observation-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-y-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-(--ex-focus-ring) focus-visible:ring-inset"
      aria-label={t(msg("Observation"))}
      tabIndex={visible ? 0 : -1}
    >
      <h2 className="text-sm font-medium">
        <T>Observation</T>
      </h2>
      {subscription ? (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-(color:--ex-text-muted)">
            <T>Status</T>
          </dt>
          <dd>
            <Var>{subscription.status}</Var>
          </dd>
          <dt className="text-(color:--ex-text-muted)">
            <T>Source</T>
          </dt>
          <dd className="wrap-anywhere">
            <Var>{subscription.sourceKind}</Var>
          </dd>
          <dt className="text-(color:--ex-text-muted)">
            <T>Target</T>
          </dt>
          <dd className="wrap-anywhere">
            <Var>{subscription.targetKey}</Var>
          </dd>
          <dt className="text-(color:--ex-text-muted)">
            <T>Coverage</T>
          </dt>
          <dd>{coverageLabel(projection.coverageMode, t)}</dd>
          <dt className="text-(color:--ex-text-muted)">
            <T>Covered from</T>
          </dt>
          <dd>{projection.coveredFromAt ?? t(msg("Not synced yet"))}</dd>
          <dt className="text-(color:--ex-text-muted)">
            <T>Covered through</T>
          </dt>
          <dd>{projection.coveredThroughAt ?? t(msg("Not synced yet"))}</dd>
        </dl>
      ) : (
        <p role="status">
          <T>This subscription is not in the current projection.</T>
        </p>
      )}
      {subscription?.ownerKind === "user_private" ? (
        <p role="status" data-slot="observation-private-source">
          <T>
            This is a personal source. Viewing it does not grant a Bot access. Grant disclosure
            before an automation can read it.
          </T>
        </p>
      ) : null}
      {projection.hasHistoryGap ? (
        <p role="alert" data-slot="observation-history-gap">
          <T>
            History gap: <Var>{projection.gapReason ?? t(msg("History gap"))}</Var>
          </T>
        </p>
      ) : null}
      {projection.failure ? (
        <p role="alert" data-slot="observation-collector-error">
          {projection.failure.tag === "auth_failed" ? <T>Sign-in failed</T> : <T>Rate limited</T>}
          {projection.failure.reason ? (
            <>
              {": "}
              <Var>{projection.failure.reason}</Var>
            </>
          ) : null}
        </p>
      ) : null}
      {pushSupported ? (
        <p data-slot="observation-push-capability">
          <T>
            Push updates are supported. The saved cursor uses the latest snapshot when there is no
            gap.
          </T>
        </p>
      ) : null}
      {supportedModes.length > 0 ? (
        <p className="text-sm text-(color:--ex-text-muted)">
          <T>Supported coverage:</T>{" "}
          {supportedModes.map((mode) => coverageLabel(mode, t)).join(", ")}
        </p>
      ) : null}
      {projection.focusedTitle ? (
        <p>
          <T>
            Focused event: <Var>{projection.focusedTitle}</Var>
          </T>
        </p>
      ) : null}
      {projection.intervals.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm" data-slot="observation-coverage-intervals">
          {projection.intervals.map((interval) => (
            <li key={interval.key}>
              {coverageLabel(interval.mode, t)}
              {interval.gapReason ? `: ${interval.gapReason}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {projection.clues.length > 0 ? (
        <section data-slot="observation-clues">
          <h3 className="text-sm font-medium">
            <T>Linked clues</T>
          </h3>
          <p className="text-sm text-(color:--ex-text-muted)">
            <T>Linked clue only. This link does not grant access.</T>
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {projection.clues.map((clue) => (
              <li key={clue.correlationId} className="wrap-anywhere">
                <Var>{clue.summaryTitle}</Var>
                {" · "}
                <Var>{clue.targetKind}</Var>
                {" · "}
                <Var>{clue.targetId}</Var>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section data-slot="observation-history">
        <h3 className="text-sm font-medium">
          <T>Fact history</T>
        </h3>
        {historyStatus === "loading" ? (
          <p role="status">
            <T>Loading fact history.</T>
          </p>
        ) : null}
        {historyStatus === "error" ? (
          <p role="alert">{historyError ?? <T>Fact history could not be loaded.</T>}</p>
        ) : null}
        {historyStatus === "ready" && historyItems.length === 0 ? (
          <p role="status">
            <T>No facts on this page.</T>
          </p>
        ) : null}
        {historyItems.length > 0 ? (
          <ul className="flex flex-col gap-2 text-sm">
            {historyItems.map((event) => {
              const failure = historyFailureForEvent(event);
              return (
                <li key={event.eventId} className="flex flex-col gap-1">
                  <span className="wrap-anywhere">{event.summaryTitle}</span>
                  {failure ? (
                    <span role="status">
                      {failure.tag === "auth_failed" ? <T>Sign-in failed</T> : <T>Rate limited</T>}
                    </span>
                  ) : null}
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => onBringIntoConversation(event)}
                  >
                    <T>Bring into the current conversation</T>
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="flex gap-2">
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
        <p className="text-sm text-(color:--ex-text-muted)">
          <T>Closing this view does not stop the subscription.</T>
        </p>
        {bringNotice ? <p role="status">{bringNotice}</p> : null}
      </section>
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
  const t = useMessages();
  const registry = useContext(RegistryContext);
  const environmentId = usePrimaryEnvironmentId();
  const projectionState = useExodusObservationProjection(environmentId);
  const catalog = useObservationSourceCatalog(visible);
  const projection = projectObservationResource(
    projectionState.state,
    resource.subscriptionId,
    resource.eventId,
  );
  const supportedModes =
    catalog.sources?.find((entry) => entry.kind === projection.subscription?.sourceKind)
      ?.supportedCoverageModes ?? [];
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
  const requestKey = `${visible ? "shown" : "hidden"}:${environmentId ?? ""}:${cursor ?? ""}`;
  const current = result?.key === requestKey ? result : null;
  const canRead = visible && environmentId !== null && registry != null;
  const historyStatus = !canRead ? "idle" : (current?.status ?? "loading");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- aborts and replaces the history read while this view is mounted
  useEffect(() => {
    if (!visible || environmentId === null || registry == null) return;
    const controller = new AbortController();
    const key = `${visible ? "shown" : "hidden"}:${environmentId}:${cursor ?? ""}`;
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
  }, [visible, environmentId, registry, resource.subscriptionId, cursor]);

  return (
    <ObservationResourceBody
      visible={visible}
      projection={projection}
      supportedModes={supportedModes}
      historyItems={current?.items ?? []}
      historyStatus={historyStatus}
      historyError={null}
      hasOlderPage={pageIndex > 0}
      hasNewerPage={current?.nextCursor != null}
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
      bringNotice={bringNotice}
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
