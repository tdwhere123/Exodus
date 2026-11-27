import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";

import { SourceControlDrivers } from "../../workspace/source-control/forge/SourceControlDrivers.ts";
import * as IssueTrackerHostLive from "../../workspace/source-control/issue/IssueTrackerHostLive.ts";
import {
  fromTrackers,
  IssueTrackerRegistry,
} from "../../workspace/source-control/issue/IssueTrackerRegistry.ts";
import { layer as layerBuiltInSourceControlDrivers } from "./sourceControlBuiltInDrivers.ts";

export { fromTrackers, IssueTrackerRegistry };

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = [LinearDriver.make];

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlDrivers;
  const standalone = yield* Effect.all(STANDALONE_TRACKERS);
  return fromTrackers([...drivers.flatMap(({ instance }) => instance.issues ?? []), ...standalone]);
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(Layer.merge(layerBuiltInSourceControlDrivers, IssueTrackerHostLive.layer)),
);
