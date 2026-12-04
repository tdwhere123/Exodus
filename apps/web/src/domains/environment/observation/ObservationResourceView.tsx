import { T, Var, useGT } from "gt-react";

import type { ViewProps } from "~/space/viewRegistry";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useExodusObservationProjection } from "~/state/exodus";

/** Subscription status and recent event titles. Connector history stays a later panel. */
export default function ObservationResourceView({
  resource,
  visible,
}: ViewProps<"observation">) {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const projection = useExodusObservationProjection(environmentId);
  const subscription = projection.state.subscriptions[resource.subscriptionId];
  const events = Object.values(projection.state.events)
    .filter((event) => event.subscriptionId === resource.subscriptionId)
    .toSorted((left, right) => right.occurredAt.localeCompare(left.occurredAt))
    .slice(0, 8);
  const focused = resource.eventId
    ? projection.state.events[resource.eventId]
    : undefined;

  return (
    <section
      data-slot="observation-resource-view"
      data-visible={visible ? "true" : "false"}
      className="flex min-h-0 flex-1 flex-col gap-3 p-4"
      aria-label={gt("Observation")}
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
        </dl>
      ) : (
        <p role="status">
          <T>This subscription is not in the current projection.</T>
        </p>
      )}
      {focused ? (
        <p>
          <T>
            Focused event: <Var>{focused.summaryTitle}</Var>
          </T>
        </p>
      ) : null}
      {events.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {events.map((event) => (
            <li key={event.eventId} className="wrap-anywhere">
              {event.summaryTitle}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
