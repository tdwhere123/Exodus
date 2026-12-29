import {
  BUILTIN_OBSERVATION_SOURCE_KINDS as builtins,
  type EnvironmentSourceRegistry,
} from "@exodus/observation-core/source";

const legacyKinds = {
  schedule: builtins.schedule,
  webhook: builtins.webhook,
  pull_request: builtins.pullRequest,
  issue: builtins.issue,
  host_perception: builtins.hostPerception,
  workflow: builtins.workflow,
} as const;

const builtInKinds = new Set<string>(Object.values(builtins));

export function canonicalObservationSourceKind(sourceKind: string): string {
  return Object.hasOwn(legacyKinds, sourceKind)
    ? legacyKinds[sourceKind as keyof typeof legacyKinds]
    : sourceKind;
}

export function sourceKindAliases(sourceKind: string): ReadonlyArray<string> {
  const kind = canonicalObservationSourceKind(sourceKind);
  return [
    kind,
    ...Object.entries(legacyKinds).flatMap(([alias, canonical]) =>
      canonical === kind ? [alias] : [],
    ),
  ];
}

export function lookupSourceDefinition(
  sourceKind: string,
  definitions: EnvironmentSourceRegistry["Service"]["definitions"] | undefined,
) {
  const kind = canonicalObservationSourceKind(sourceKind);
  return definitions?.find((definition) => definition.kind === kind);
}

export function isSupportedObservationSourceKind(
  sourceKind: string,
  registry?: EnvironmentSourceRegistry["Service"],
): boolean {
  return (
    builtInKinds.has(canonicalObservationSourceKind(sourceKind)) ||
    lookupSourceDefinition(sourceKind, registry?.definitions) !== undefined
  );
}

export const unsupportedSourceKindError = (sourceKind: string) =>
  ({ _tag: "configuration_unavailable", detail: { _tag: "unsupported", sourceKind } }) as const;

export const unsupportedSourceKindReason = (sourceKind: string) =>
  `unsupported: source kind '${sourceKind}' is not supported`;
