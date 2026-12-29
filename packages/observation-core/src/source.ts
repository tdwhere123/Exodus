import {
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  EntityVersion,
  ObservationSubscriptionId,
  Revision,
} from "@exodus/contracts/protocol/identity";
import { ObservationInstant, type ObservationSubscription } from "@exodus/contracts/observation";
import { copySorted } from "@exodus/shared/Array";
import {
  encodeRegistryConfig,
  readRegistryConfig,
} from "@exodus/shared/observation/registryConfig";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const strictStruct = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct(fields).annotate({ parseOptions: { onExcessProperty: "error" } });

const OBSERVATION_SOURCE_KIND_PATTERN =
  /^[a-z](?:[a-z0-9-]*[a-z0-9])?\.[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

export const ObservationSourceKind = Schema.String.check(
  Schema.isMaxLength(128),
  Schema.isPattern(OBSERVATION_SOURCE_KIND_PATTERN),
).pipe(Schema.brand("ObservationSourceKind"));
export type ObservationSourceKind = typeof ObservationSourceKind.Type;

export const isObservationSourceKind = Schema.is(ObservationSourceKind);

const decodeObservationSourceKindOption = Schema.decodeUnknownOption(ObservationSourceKind);

export function parseObservationSourceKind(value: string): ObservationSourceKind | null {
  return Option.getOrNull(decodeObservationSourceKindOption(value));
}

export const BUILTIN_OBSERVATION_SOURCE_KINDS = {
  schedule: ObservationSourceKind.make("builtin.schedule"),
  webhook: ObservationSourceKind.make("builtin.webhook"),
  pullRequest: ObservationSourceKind.make("builtin.pull-request"),
  issue: ObservationSourceKind.make("builtin.issue"),
  hostPerception: ObservationSourceKind.make("builtin.host-perception"),
  workflow: ObservationSourceKind.make("builtin.workflow"),
  workspaceFiles: ObservationSourceKind.make("builtin.workspace-files"),
} as const satisfies Readonly<Record<string, ObservationSourceKind>>;

export const SourceTrustTier = Schema.Literals(["external_untrusted", "host_local"]);
export type SourceTrustTier = typeof SourceTrustTier.Type;

export const ObservationCoverageMode = Schema.Literals([
  "full_catchup",
  "latest_snapshot",
  "push_stream",
]);
export type ObservationCoverageMode = typeof ObservationCoverageMode.Type;

export const ObservationHistoryGap = strictStruct({
  reason: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  gapFromAt: Schema.NullOr(ObservationInstant),
  gapThroughAt: Schema.NullOr(ObservationInstant),
  detectedAt: ObservationInstant,
}).check(
  Schema.makeFilter(
    ({ gapFromAt, gapThroughAt }) =>
      gapFromAt === null || gapThroughAt === null || gapFromAt <= gapThroughAt,
    { expected: "ordered gap time bounds" },
  ),
);
export type ObservationHistoryGap = typeof ObservationHistoryGap.Type;

const checkOrderedCoverageBounds = Schema.makeFilter(
  ({
    coveredFromAt,
    coveredThroughAt,
  }: {
    readonly coveredFromAt: ObservationInstant | null;
    readonly coveredThroughAt: ObservationInstant | null;
  }) => coveredFromAt === null || coveredThroughAt === null || coveredFromAt <= coveredThroughAt,
  { expected: "ordered coverage time bounds" },
);

export const ObservationCursor = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  cursorToken: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(4096))),
  coverageMode: ObservationCoverageMode,
  coveredFromAt: Schema.NullOr(ObservationInstant),
  coveredThroughAt: Schema.NullOr(ObservationInstant),
  historyGap: Schema.NullOr(ObservationHistoryGap),
  syncedAt: ObservationInstant,
  version: EntityVersion,
}).check(checkOrderedCoverageBounds);
export type ObservationCursor = typeof ObservationCursor.Type;

export const ObservationCoverageInterval = strictStruct({
  subscriptionId: ObservationSubscriptionId,
  cursorVersion: Revision,
  intervalOrdinal: NonNegativeInt,
  coverageMode: ObservationCoverageMode,
  coveredFromAt: Schema.NullOr(ObservationInstant),
  coveredThroughAt: Schema.NullOr(ObservationInstant),
  historyGap: Schema.NullOr(ObservationHistoryGap),
  recordedAt: ObservationInstant,
}).check(checkOrderedCoverageBounds);
export type ObservationCoverageInterval = typeof ObservationCoverageInterval.Type;

export interface EnvironmentSourceDefinition<Config = unknown> {
  readonly kind: ObservationSourceKind;
  readonly trustTier: SourceTrustTier;
  readonly configVersion: typeof PositiveInt.Type;
  readonly configSchema: Schema.Codec<Config, unknown>;
  readonly supportedCoverageModes: ReadonlyArray<ObservationCoverageMode>;
  /** Only for a producer whose checkpoint commits in state-change order, regardless of event time. */
  readonly entityOrder?: "cursor";
  readonly normalizeTarget: (config: Config) => string;
  readonly normalizeFilter: (config: Config) => string;
  /** Within one owner scope, an unscheduled subscription is identified by its source configuration. */
  readonly reuseByConfig?: true;
  readonly describeSource?: (config: Config) => string;
  /** Revalidate persisted configuration against the mounted version before starting collection. */
  readonly acceptsConfig?: (subscription: ObservationSubscription) => boolean;
  /** Validate writes to active source configuration before any durable mutation. */
  readonly admitSubscription?: (
    proposed: ObservationSubscription,
    previous?: ObservationSubscription,
  ) => boolean;
  /** A shared, user-owned collection whose authority is an external account.
   * Return null only for a validated direct target that does not use an account; undefined rejects a malformed target.
   */
  readonly privateExternalAccount?: (record: {
    readonly targetKey: string;
    readonly filterDigest: string;
  }) =>
    | {
        readonly connectorKind: string;
        readonly accountId: string;
        readonly requiredScope: string;
      }
    | null
    | undefined;
}

// Type-erased descriptor for heterogeneous registries while preserving per-definition Config typing.
export type AnyEnvironmentSourceDefinition = EnvironmentSourceDefinition<any>;

export const defineEnvironmentSource = <Config>(
  definition: EnvironmentSourceDefinition<Config>,
): EnvironmentSourceDefinition<Config> => definition;

/** Public text fields share the catalog wire identity. Custom target encodings
 * require a dedicated source definition and matching configuration surface. */
export function defineRegistrySource<Config extends Readonly<Record<string, string>>>(
  definition: Omit<
    EnvironmentSourceDefinition<Config>,
    | "normalizeTarget"
    | "normalizeFilter"
    | "privateExternalAccount"
    | "acceptsConfig"
    | "reuseByConfig"
  >,
) {
  const decode = Schema.decodeUnknownOption(definition.configSchema);
  const identity = (config: Config) => encodeRegistryConfig(config, definition.configVersion);
  function readConfig(subscription: ObservationSubscription) {
    if (subscription.sourceKind !== definition.kind) return undefined;
    const stored = readRegistryConfig(subscription);
    if (!stored || stored.configVersion !== definition.configVersion) return undefined;
    const config = decode(stored.values, { onExcessProperty: "error" });
    if (Option.isNone(config) || identity(config.value).filterDigest !== subscription.filterDigest)
      return undefined;
    return config.value;
  }
  return {
    ...definition,
    reuseByConfig: true as const,
    normalizeTarget: (config: Config) => identity(config).targetKey,
    normalizeFilter: (config: Config) => identity(config).filterDigest,
    readConfig,
    acceptsConfig: (subscription: ObservationSubscription) =>
      readConfig(subscription) !== undefined,
  };
}

export class DuplicateObservationSourceKindError extends Schema.TaggedError<
  DuplicateObservationSourceKindError,
  { readonly brand: unique symbol }
>()("DuplicateObservationSourceKindError", {
  sourceKind: ObservationSourceKind,
}) {
  override get message(): string {
    return `Observation source kind '${this.sourceKind}' is already registered.`;
  }
}

export class UnsupportedObservationSourceKindError extends Schema.TaggedError<
  UnsupportedObservationSourceKindError,
  { readonly brand: unique symbol }
>()("unsupported", {
  sourceKind: Schema.String,
}) {
  override get message(): string {
    return `Observation source kind '${this.sourceKind}' is not supported by the active registry.`;
  }
}

export type EnvironmentSourceLookupResult =
  | {
      readonly kind: "found";
      readonly definition: AnyEnvironmentSourceDefinition;
    }
  | {
      readonly kind: "unknown_source_kind";
      readonly sourceKind: string;
    };

export interface EnvironmentSourceRegistryHandle {
  readonly definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>;
  readonly has: (kind: string) => boolean;
  readonly lookup: (kind: string) => EnvironmentSourceLookupResult;
  readonly extend: (definition: AnyEnvironmentSourceDefinition) => EnvironmentSourceRegistryHandle;
}

function buildDefinitionMap(definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>):
  | {
      readonly ok: true;
      readonly byKind: ReadonlyMap<string, AnyEnvironmentSourceDefinition>;
      readonly sorted: ReadonlyArray<AnyEnvironmentSourceDefinition>;
    }
  | { readonly ok: false; readonly duplicateKind: ObservationSourceKind } {
  const byKind = new Map<string, AnyEnvironmentSourceDefinition>();
  for (const definition of definitions) {
    if (byKind.has(definition.kind)) {
      return { ok: false, duplicateKind: definition.kind };
    }
    byKind.set(definition.kind, definition);
  }
  const sorted = Object.freeze(
    copySorted(definitions, (left, right) => left.kind.localeCompare(right.kind)),
  );
  return { ok: true, byKind, sorted };
}

function toRegistryHandle(
  byKind: ReadonlyMap<string, AnyEnvironmentSourceDefinition>,
  sorted: ReadonlyArray<AnyEnvironmentSourceDefinition>,
): EnvironmentSourceRegistryHandle {
  return Object.freeze<EnvironmentSourceRegistryHandle>({
    definitions: sorted,
    has: (kind) => byKind.has(kind),
    lookup: (kind) => {
      const definition = byKind.get(kind);
      return definition === undefined
        ? { kind: "unknown_source_kind", sourceKind: kind }
        : { kind: "found", definition };
    },
    extend: (definition) => makeEnvironmentSourceRegistry([...sorted, definition]),
  });
}

export function makeEnvironmentSourceRegistry(
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
): EnvironmentSourceRegistryHandle {
  const built = buildDefinitionMap(definitions);
  if (!built.ok) {
    throw new DuplicateObservationSourceKindError({ sourceKind: built.duplicateKind });
  }
  return toRegistryHandle(built.byKind, built.sorted);
}

export class EnvironmentSourceRegistry extends Context.Service<
  EnvironmentSourceRegistry,
  {
    readonly definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>;
    readonly lookup: (kind: string) => Effect.Effect<EnvironmentSourceLookupResult>;
    readonly requireForExecution: (
      kind: string,
    ) => Effect.Effect<AnyEnvironmentSourceDefinition, UnsupportedObservationSourceKindError>;
  }
>()("@exodus/observation-core/source/EnvironmentSourceRegistry") {}

function toRegistryService(
  registry: EnvironmentSourceRegistryHandle,
): EnvironmentSourceRegistry["Service"] {
  return EnvironmentSourceRegistry.of({
    definitions: registry.definitions,
    lookup: Effect.fn("EnvironmentSourceRegistry.lookup")((kind: string) =>
      Effect.succeed(registry.lookup(kind)),
    ),
    requireForExecution: Effect.fn("EnvironmentSourceRegistry.requireForExecution")(function* (
      kind: string,
    ) {
      const found = registry.lookup(kind);
      if (found.kind === "found") return found.definition;
      return yield* new UnsupportedObservationSourceKindError({ sourceKind: kind });
    }),
  });
}

const makeEnvironmentSourceRegistryService = (
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
): Effect.Effect<EnvironmentSourceRegistry["Service"], DuplicateObservationSourceKindError> => {
  const built = buildDefinitionMap(definitions);
  if (!built.ok) {
    return Effect.fail(
      new DuplicateObservationSourceKindError({ sourceKind: built.duplicateKind }),
    );
  }
  return Effect.succeed(toRegistryService(toRegistryHandle(built.byKind, built.sorted)));
};

export const layerFromDefinitions = (
  definitions: ReadonlyArray<AnyEnvironmentSourceDefinition>,
): Layer.Layer<EnvironmentSourceRegistry, DuplicateObservationSourceKindError> =>
  Layer.effect(EnvironmentSourceRegistry, makeEnvironmentSourceRegistryService(definitions));

export const layerEmpty: Layer.Layer<EnvironmentSourceRegistry> = Layer.sync(
  EnvironmentSourceRegistry,
  () => toRegistryService(makeEnvironmentSourceRegistry([])),
);
