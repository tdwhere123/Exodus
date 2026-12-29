import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type { ObservationFactSink } from "@exodus/observation-core/sink";
import type {
  ObservationCursor,
  AnyEnvironmentSourceDefinition,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { canonicalObservationSourceKind } from "./subscription/sourceKindSupport.ts";

/** A captured sink cannot outlive this poll or the push handle that acquired it. */
export function bindObservationCollection(
  sink: ObservationFactSink["Service"],
  { subscriptionId, version }: ObservationSubscription,
  hostActive: () => boolean,
) {
  let active = true;
  const collection = { subscriptionId, version, isActive: () => active && hostActive() };
  const bound: ObservationFactSink["Service"] = {
    commit: (batch, cursor) => sink.commit(batch, cursor, collection),
  };
  return {
    sink: bound,
    isActive: collection.isActive,
    release: () => {
      active = false;
    },
  };
}

export class ObservationCollectorFailed extends Schema.TaggedError<ObservationCollectorFailed>()(
  "ObservationCollectorFailed",
  { detail: Schema.String },
) {}

export interface PollObservationCollector<R = never> {
  readonly lifecycle: "poll";
  readonly definition: AnyEnvironmentSourceDefinition;
  /** Missing means this subscription is not due and is not a failure. */
  readonly intervalMs: (subscription: ObservationSubscription) => number | undefined;
  /** `due` collects on every scheduler wake. `interval` waits out the period. */
  readonly pace: "due" | "interval";
  /** A true result requests a bounded follow-up for already observed work. */
  readonly collect: (
    subscription: ObservationSubscription,
    cursor: ObservationCursor | null,
  ) => Effect.Effect<boolean | void, ObservationCollectorFailed, R>;
}

export interface PushObservationCollector<R = never> {
  readonly lifecycle: "push";
  readonly definition: AnyEnvironmentSourceDefinition;
  /** Revalidate native handles and their authority independently of subscription revisions. */
  readonly isCurrent?: (subscription: ObservationSubscription) => Effect.Effect<boolean>;
  readonly start: (
    subscription: ObservationSubscription,
  ) => Effect.Effect<void, ObservationCollectorFailed, R>;
  readonly stop: (
    subscriptionId: ObservationSubscriptionId,
  ) => Effect.Effect<void, ObservationCollectorFailed, R>;
}

export type MountedObservationCollector<R = never> =
  | PollObservationCollector<R>
  | PushObservationCollector<R>;

/** A unique contribution may replace a default. Conflicting contributions cannot pick a winner. */
export function selectObservationCollector<R>(
  sourceKind: string,
  collectors: ReadonlyArray<MountedObservationCollector<R>>,
  defaults?: ReadonlyArray<MountedObservationCollector<R>>,
): MountedObservationCollector<R> | undefined {
  const canonical = canonicalObservationSourceKind(sourceKind);
  let selected: MountedObservationCollector<R> | undefined;
  for (const collector of collectors) {
    if (canonicalObservationSourceKind(collector.definition.kind) !== canonical) continue;
    if (selected && selected !== collector) return undefined;
    selected = collector;
  }
  return selected ?? (defaults && selectObservationCollector(canonical, defaults));
}

export function mountObservationCollectors<R>({
  workspaceFiles,
  builtinPolls,
  contributions,
}: {
  readonly workspaceFiles: PushObservationCollector<R>;
  readonly builtinPolls: ReadonlyArray<PollObservationCollector<R>>;
  readonly contributions: ReadonlyArray<MountedObservationCollector<R>>;
}) {
  // Persisted file subscriptions have no provider ID. Only their receipt owner may mount them.
  const mounted: MountedObservationCollector<R>[] = [workspaceFiles];
  const kinds = new Set(
    [...builtinPolls, ...contributions].map((driver) =>
      canonicalObservationSourceKind(driver.definition.kind),
    ),
  );
  kinds.delete(canonicalObservationSourceKind(workspaceFiles.definition.kind));
  const ambiguous: string[] = [];
  for (const kind of kinds) {
    const driver = selectObservationCollector(kind, contributions, builtinPolls);
    if (driver) mounted.push(driver);
    else ambiguous.push(kind);
  }
  return { mounted, ambiguous };
}

/** Drivers can consume the production sink after their definitions have been registered. */
export class ObservationCollectorContributions extends Context.Service<
  ObservationCollectorContributions,
  { readonly collectors: ReadonlyArray<MountedObservationCollector<ObservationFactSink>> }
>()("@exodus/server/observation/collectorDriverRegistry/ObservationCollectorContributions") {}
