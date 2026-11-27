import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { IssueTrackerKind } from "@exodus/contracts/workspace";
import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";
import {
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@exodus/source-control-core/server/IssueTracker";

import * as BuiltInDrivers from "./sourceControlBuiltInDrivers.ts";
import * as IssueTrackerHostLive from "../../workspace/source-control/issue/IssueTrackerHostLive.ts";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => IssueTrackerApi | null;
    readonly kinds: ReadonlyArray<IssueTrackerKind>;
    /** The trackers a user connects with a credential of their own, in registration order. */
    readonly standalone: ReadonlyArray<StandaloneIssueTrackerApi>;
  }
>()("@exodus/server/composition/drivers/IssueTrackerRegistry") {}

/** Exported for tests, which stand a registry up from trackers they supply themselves. */
export function fromTrackers(
  trackers: ReadonlyArray<IssueTrackerApi>,
): IssueTrackerRegistry["Service"] {
  const byKind = new Map<IssueTrackerKind, IssueTrackerApi>();
  for (const tracker of trackers) {
    if (byKind.has(tracker.kind)) {
      throw new Error(`Issue tracker '${tracker.kind}' is registered more than once.`);
    }
    byKind.set(tracker.kind, tracker);
  }
  return {
    get: (kind) => byKind.get(kind) ?? null,
    kinds: trackers.map((tracker) => tracker.kind),
    standalone: trackers.filter(isStandaloneIssueTracker),
  };
}

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = [LinearDriver.make];

const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  const standalone = yield* Effect.all(STANDALONE_TRACKERS);
  return fromTrackers([...drivers.flatMap(({ instance }) => instance.issues ?? []), ...standalone]);
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(Layer.merge(BuiltInDrivers.layer, IssueTrackerHostLive.layer)),
);
