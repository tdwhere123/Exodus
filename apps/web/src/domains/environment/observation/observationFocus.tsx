import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  environmentConnectionAtom,
  environmentSessionGenerationAtom,
} from "@exodus/client-runtime/transport/rpc";
import { getOrNull } from "effect/Option";
import { Atom } from "effect/reactivity";
import { T, Var, msg, useLocale, useMessages } from "gt-react";
import { useContext, useEffect } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import type { ViewProps } from "~/space/viewRegistry";
import {
  discardObservationFocus,
  observationFocusReceipts,
} from "~/environments/observationFocusReceipts";
import { useExodusObservationProjection } from "~/environments/exodus";
import { MatterEvidenceActions } from "~/domains/work/matter/MatterTimeline";
import { Badge } from "~/ui/primitives/badge";
import { canShowObservationEvents } from "./observationViewModel";

const inactive = Atom.make(0);
const inactiveConnection = Atom.make(null);

export function useObservationSession() {
  const environmentId = usePrimaryEnvironmentId();
  const generation = useAtomValue(
    environmentId === null
      ? inactive
      : environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const connection = useAtomValue(
    environmentId === null
      ? inactiveConnection
      : environmentConnectionAtom(connectionAtomRuntime, environmentId),
  );
  const established = connection?._tag === "Success" ? connection.value : null;
  const session = established?.[0].phase === "connected" ? getOrNull(established[1]) : null;
  return { environmentId, generation, session };
}

export function ObservationFocusedView({ resource, visible }: ViewProps<"observation">) {
  const registry = useContext(RegistryContext);
  const { environmentId, generation, session } = useObservationSession();
  const locale = useLocale();
  const t = useMessages();
  const key = resourceRefIdentityKey(resource);
  const receipt = useAtomValue(observationFocusReceipts).get(key);
  const current =
    receipt !== undefined &&
    session !== null &&
    generation !== 0 &&
    receipt.environmentId === environmentId &&
    receipt.session === session &&
    receipt.generation === generation &&
    receipt.summary.eventId === resource.eventId;
  const projection = useExodusObservationProjection(current ? environmentId : null, undefined, [
    "subscriptions",
  ]);
  const subscription = projection.state.subscriptions[resource.subscriptionId];
  const readable =
    canShowObservationEvents(projection.status, subscription) &&
    (subscription?.sourceKind !== "external.news" ||
      receipt?.summary.subscriptionVersion === subscription.version);
  const summary = current && readable ? receipt.summary : undefined;
  const failed = current && projection.status === "error";
  const pending = current && !failed && projection.status !== "ready";
  // Keep the picker mounted while the projection cannot confirm or deny this receipt.
  const retainPicker =
    projection.status !== "ready" || (readable && subscription?.sourceKind === "external.news");

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Remove invalid receipts even while a retained view is parked.
  useEffect(() => {
    if (receipt && (!current || (projection.status === "ready" && !readable))) {
      discardObservationFocus(registry, key, receipt);
    }
  }, [current, key, projection.status, readable, receipt, registry]);

  return (
    <section
      data-slot="observation-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-y-contain bg-(--ex-canvas) p-4 text-(color:--ex-text) outline-none focus-visible:ring-2 focus-visible:ring-(--ex-focus-ring) focus-visible:ring-inset"
      aria-label={t(msg("Observation"))}
      tabIndex={visible ? 0 : -1}
    >
      <div className="flex flex-col gap-3 rounded-(--ex-radius-card) bg-(--ex-surface) p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-(length:--ex-text-title) font-semibold tracking-(--ex-tracking-title)">
            <T>Observation</T>
          </h2>
          <Badge size="sm" variant={summary ? "success" : pending ? "secondary" : "warning"}>
            {summary ? (
              <T>Recorded</T>
            ) : failed ? (
              <T>Read failed</T>
            ) : pending ? (
              projection.status === "syncing" ? (
                <T>Syncing…</T>
              ) : (
                <T>Loading…</T>
              )
            ) : (
              <T>Unavailable</T>
            )}
          </Badge>
        </div>
        <div className="flex flex-col gap-2 rounded-(--ex-radius-row) bg-(--ex-surface-subtle) p-3 text-(length:--ex-text-caption)">
          {summary && (
            <p className="wrap-anywhere text-(color:--ex-text)">
              <T>
                Focused event: <Var>{summary.summaryTitle}</Var>
              </T>
            </p>
          )}
          {summary && (
            <time
              dateTime={summary.occurredAt}
              className="tabular-nums text-(color:--ex-text-muted)"
            >
              {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                new Date(summary.occurredAt),
              )}
            </time>
          )}
          {!summary && (
            <p role={failed ? "alert" : "status"} className="text-(color:--ex-text-muted)">
              {pending ? (
                <T>Checking access to this event…</T>
              ) : failed ? (
                <T>Could not check access to this event. Try opening it again.</T>
              ) : (
                <T>Reopen this event to verify access to its source.</T>
              )}
            </p>
          )}
          {current &&
            environmentId &&
            retainPicker &&
            resource.sourceId &&
            resource.sourceRevision !== undefined && (
              <MatterEvidenceActions
                key={JSON.stringify([
                  environmentId,
                  generation,
                  key,
                  receipt.summary.subscriptionVersion,
                ])}
                enabled={visible && readable}
                environmentId={environmentId}
                source={{ sourceId: resource.sourceId, revision: resource.sourceRevision }}
              />
            )}
        </div>
      </div>
    </section>
  );
}
