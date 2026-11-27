import { LEGACY_OBSERVATION_SOURCE_KINDS } from "@exodus/contracts/exodus";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  type EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";

const builtInKinds = new Set<string>([
  ...LEGACY_OBSERVATION_SOURCE_KINDS,
  ...Object.values(BUILTIN_OBSERVATION_SOURCE_KINDS),
]);

export function isSupportedObservationSourceKind(
  sourceKind: string,
  registry?: EnvironmentSourceRegistry["Service"],
): boolean {
  return builtInKinds.has(sourceKind) || registry?.definitions.some((definition) => definition.kind === sourceKind) === true;
}

export const unsupportedSourceKindError = (sourceKind: string) =>
  ({ _tag: "configuration_unavailable", detail: { _tag: "unsupported", sourceKind } }) as const;
