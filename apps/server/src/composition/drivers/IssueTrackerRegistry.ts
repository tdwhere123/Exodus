import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as LinearDriver from "@exodus/issue-tracker-linear/server/driver";
import type { IssueTrackerKind, SourceControlProviderKind } from "@exodus/contracts/workspace";

import { SourceControlDrivers } from "../../workspace/source-control/forge/SourceControlDrivers.ts";
import * as IssueTrackerHostLive from "../../workspace/source-control/issue/IssueTrackerHostLive.ts";
import {
  fromTrackers,
  IssueTrackerRegistry,
} from "../../workspace/source-control/issue/IssueTrackerRegistry.ts";
import { layer as layerBuiltInSourceControlDrivers } from "./sourceControlBuiltInDrivers.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

export { fromTrackers, IssueTrackerRegistry };

/** Trackers that are not a git host's own. Each signs requests with a credential from Settings. */
const STANDALONE_TRACKERS = [LinearDriver.make];

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlDrivers;
  const standalone = yield* Effect.all(STANDALONE_TRACKERS);
  const forgeKinds = new Set(
    sourceControlDefinitions.definitions.map((definition) => String(definition.kind)),
  );
  return {
    kinds: [
      ...sourceControlDefinitions.definitions.map(
        (definition) => definition.kind as unknown as IssueTrackerKind,
      ),
      ...standalone.map((tracker) => tracker.kind),
    ],
    standalone,
    get: (kind: IssueTrackerKind) => {
      const local = standalone.find((tracker) => tracker.kind === kind);
      if (local !== undefined) return Effect.succeed(local);
      if (!forgeKinds.has(String(kind))) return Effect.succeed(null);
      return drivers
        .get(kind as unknown as SourceControlProviderKind)
        .pipe(Effect.map((entry) => entry?.instance.issues ?? null));
    },
  };
});

export const layer = Layer.effect(IssueTrackerRegistry, make).pipe(
  Layer.provide(Layer.merge(layerBuiltInSourceControlDrivers, IssueTrackerHostLive.layer)),
);
