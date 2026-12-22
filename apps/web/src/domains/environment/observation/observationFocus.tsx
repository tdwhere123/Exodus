import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  environmentConnectionAtom,
  environmentSessionGenerationAtom,
} from "@exodus/client-runtime/transport/rpc";
import { getOrNull } from "effect/Option";
import { Atom } from "effect/reactivity";
import { T, Var, msg, useLocale, useMessages } from "gt-react";
import { useContext } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import type { ViewProps } from "~/space/viewRegistry";
import { readVerifiedObservationFocus } from "~/environments/observationFocusReceipts";
import { Badge } from "~/ui/primitives/badge";

const inactive = Atom.make(0);
const inactiveConnection = Atom.make(null);

export function ObservationFocusedView({ resource, visible }: ViewProps<"observation">) {
  const registry = useContext(RegistryContext);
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
  const locale = useLocale();
  const t = useMessages();
  const established = connection?._tag === "Success" ? connection.value : null;
  const session = established?.[0].phase === "connected" ? getOrNull(established[1]) : null;
  const summary = readVerifiedObservationFocus(
    registry,
    resource,
    environmentId,
    generation,
    session,
  );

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
          <Badge size="sm" variant={summary ? "success" : "warning"}>
            {summary ? <T>Recorded</T> : <T>Unavailable</T>}
          </Badge>
        </div>
        {summary ? (
          <div className="flex flex-col gap-2 rounded-(--ex-radius-row) bg-(--ex-surface-subtle) p-3 text-(length:--ex-text-caption)">
            <p className="wrap-anywhere text-(color:--ex-text)">
              <T>
                Focused event: <Var>{summary.summaryTitle}</Var>
              </T>
            </p>
            <time
              dateTime={summary.occurredAt}
              className="tabular-nums text-(color:--ex-text-muted)"
            >
              {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
                new Date(summary.occurredAt),
              )}
            </time>
          </div>
        ) : (
          <p
            role="status"
            className="rounded-(--ex-radius-row) bg-(--ex-surface-subtle) p-3 text-(length:--ex-text-caption) text-(color:--ex-text-muted)"
          >
            <T>Reopen this event from the inbox to verify its source.</T>
          </p>
        )}
      </div>
    </section>
  );
}
