import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  defineEnvironmentSource,
} from "@exodus/observation-core/source";
import * as Schema from "effect/Schema";

export const workflowSourceDefinition = defineEnvironmentSource({
  kind: BUILTIN_OBSERVATION_SOURCE_KINDS.workflow,
  trustTier: "host_local",
  configVersion: 1,
  configSchema: Schema.Struct({ workflow: Schema.String }),
  supportedCoverageModes: ["push_stream"],
  normalizeTarget: ({ workflow }) => workflow,
  normalizeFilter: () => "",
});
