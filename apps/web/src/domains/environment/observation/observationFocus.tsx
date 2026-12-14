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
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-y-contain p-4 outline-none focus-visible:ring-2 focus-visible:ring-(--ex-focus-ring) focus-visible:ring-inset"
      aria-label={t(msg("Observation"))}
      tabIndex={visible ? 0 : -1}
    >
      <h2 className="text-sm font-medium">
        <T>Observation</T>
      </h2>
      {summary ? (
        <>
          <p>
            <T>
              Focused event: <Var>{summary.summaryTitle}</Var>
            </T>
          </p>
          <time dateTime={summary.occurredAt}>
            {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
              new Date(summary.occurredAt),
            )}
          </time>
        </>
      ) : (
        <p role="status">
          <T>Reopen this event from the inbox to verify its source.</T>
        </p>
      )}
    </section>
  );
}
