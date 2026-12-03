import type { IssueTrackerKind } from "@exodus/contracts/workspace";
import {
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
} from "@exodus/source-control-core/server/IssueTracker";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  {
    /** Null for a kind with no implementation, which the service reports as unsupported. */
    readonly get: (kind: IssueTrackerKind) => Effect.Effect<IssueTrackerApi | null>;
    readonly kinds: ReadonlyArray<IssueTrackerKind>;
    /** The trackers a user connects with a credential of their own, in registration order. */
    readonly standalone: ReadonlyArray<StandaloneIssueTrackerApi>;
  }
>()("@exodus/server/workspace/source-control/issue/IssueTrackerRegistry") {}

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
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    kinds: trackers.map((tracker) => tracker.kind),
    standalone: trackers.filter(isStandaloneIssueTracker),
  };
}
