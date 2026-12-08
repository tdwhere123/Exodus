import { PositiveInt } from "@exodus/contracts/protocol/identity";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
  type AnyEnvironmentSourceDefinition,
  type ObservationCoverageMode,
} from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

import { hostPerceptionSourceDefinition } from "../../host/perception/hostTransitionCollector.ts";
import { scheduleSourceDefinition } from "../../host/perception/scheduleClockCollector.ts";
import { workflowSourceDefinition } from "../fact-sink/workflowSource.ts";

const externalSource = (
  kind: (typeof BUILTIN_OBSERVATION_SOURCE_KINDS)[keyof typeof BUILTIN_OBSERVATION_SOURCE_KINDS],
  supportedCoverageModes: ReadonlyArray<ObservationCoverageMode>,
) =>
  defineEnvironmentSource({
    kind,
    trustTier: "external_untrusted",
    configVersion: PositiveInt.make(1),
    configSchema: Schema.Unknown,
    supportedCoverageModes,
    normalizeTarget: () => "",
    normalizeFilter: () => "",
  });

/**
 * Fallback definitions for trust and restart classification when the
 * composition source layer is absent. Production registers the connector
 * definitions from `composition/connectors`, which own the config schemas.
 */
export const builtinObservationSourceDefinitions: ReadonlyArray<AnyEnvironmentSourceDefinition> = [
  externalSource(BUILTIN_OBSERVATION_SOURCE_KINDS.webhook, ["push_stream"]),
  externalSource(BUILTIN_OBSERVATION_SOURCE_KINDS.pullRequest, [
    "latest_snapshot",
    "full_catchup",
  ]),
  externalSource(BUILTIN_OBSERVATION_SOURCE_KINDS.issue, ["latest_snapshot", "full_catchup"]),
  scheduleSourceDefinition,
  hostPerceptionSourceDefinition,
  workflowSourceDefinition,
];
