import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import type {
  ObservationCursor,
  AnyEnvironmentSourceDefinition,
} from "@exodus/observation-core/source";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { canonicalObservationSourceKind } from "./subscription/sourceKindSupport.ts";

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
  readonly collect: (
    subscription: ObservationSubscription,
    cursor: ObservationCursor | null,
  ) => Effect.Effect<void, ObservationCollectorFailed, R>;
}

export interface PushObservationCollector<R = never> {
  readonly lifecycle: "push";
  readonly definition: AnyEnvironmentSourceDefinition;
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

/** Last registration for a canonical kind wins, so a contribution can replace a built-in. */
export function selectObservationCollector<R>(
  sourceKind: string,
  collectors: ReadonlyArray<MountedObservationCollector<R>>,
): MountedObservationCollector<R> | undefined {
  const canonical = canonicalObservationSourceKind(sourceKind);
  let selected: MountedObservationCollector<R> | undefined;
  for (const collector of collectors) {
    if (collector.definition.kind === canonical) selected = collector;
  }
  return selected;
}

/** Extra poll and push drivers. Built-ins stay registered in the collector layer. */
export class ObservationCollectorContributions extends Context.Service<
  ObservationCollectorContributions,
  { readonly collectors: ReadonlyArray<MountedObservationCollector> }
>()("@exodus/server/observation/collectorDriverRegistry/ObservationCollectorContributions") {}
