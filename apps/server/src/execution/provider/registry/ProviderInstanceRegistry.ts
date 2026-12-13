import {
  providerInstanceConfigEnabledFlag,
  secretReferencesInSettings,
  withSettingsSecrets,
  type ServerProvider,
  type SettingsSecretSlot,
} from "@exodus/contracts/host";
import {
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
  type ProviderDriverKind,
  type ResolvedProviderInstanceEnvironment,
} from "@exodus/contracts/protocol/identity";
import type { SecretReference } from "@exodus/contracts/access";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";

import { buildUnavailableProviderSnapshot } from "../catalog/unavailableProviderSnapshot.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import type { AnyProviderDriver, ProviderInstance } from "@exodus/provider-core/server/driver";

export class ProviderInstanceRegistry extends Context.Service<
  ProviderInstanceRegistry,
  {
    readonly getInstance: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ProviderInstance | undefined>;
    readonly listInstances: Effect.Effect<ReadonlyArray<ProviderInstance>>;
    readonly listUnavailable: Effect.Effect<ReadonlyArray<ServerProvider>>;
    /** streamChanges subscribes on consumption; use subscribeChanges before forking to avoid missing the next publish. */
    readonly streamChanges: Stream.Stream<void>;
    readonly subscribeChanges: Effect.Effect<PubSub.Subscription<void>, never, Scope.Scope>;
  }
>()("@exodus/server/execution/provider/registry/ProviderInstanceRegistry") {}

export const readProviderQuotas = Effect.fn("ProviderInstanceRegistry.readProviderQuotas")(
  function* (registry: Pick<ProviderInstanceRegistry["Service"], "listInstances">) {
    const instances = yield* registry.listInstances;
    const results = yield* Effect.forEach(
      instances,
      (instance) =>
        instance.enabled && instance.readQuotas ? instance.readQuotas : Effect.succeed([]),
      { concurrency: 4 },
    );
    // The slowest provider can finish after another instance was replaced.
    const active = new Set(yield* registry.listInstances);
    return results.flatMap((rows, index) => {
      const instance = instances[index];
      return instance && active.has(instance)
        ? rows.filter((row) => row.instanceId === instance.instanceId)
        : [];
    });
  },
);

interface InstanceSecrets {
  readonly environment: ResolvedProviderInstanceEnvironment;
  readonly config: ReadonlyArray<SettingsSecretSlot & { readonly value: string }>;
}

interface LiveEntry {
  readonly instance: ProviderInstance;
  readonly scope: Scope.Closeable;
  readonly entry: ProviderInstanceConfig;
  readonly secrets: InstanceSecrets;
}

interface RegistryState {
  readonly entries: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>;
  readonly unavailable: Ref.Ref<ReadonlyMap<ProviderInstanceId, ServerProvider>>;
  // Configs parked on an unreadable secret. A settings save that leaves one alone does not read
  // its vault again, so a locked vault is not prompted for on every unrelated save.
  readonly secretsUnreadable: Ref.Ref<ReadonlyMap<ProviderInstanceId, ProviderInstanceConfig>>;
  readonly changes: PubSub.PubSub<void>;
}

const entryEqual = (a: ProviderInstanceConfig, b: ProviderInstanceConfig): boolean =>
  Equal.equals(a, b);

const secretReferencesIn = (environment: ProviderInstanceEnvironment): Array<SecretReference> =>
  environment.flatMap((variable) => (typeof variable.value === "string" ? [] : [variable.value]));

const configSecretReferences = <R>(
  driver: AnyProviderDriver<R> | undefined,
  entry: ProviderInstanceConfig,
) => (driver === undefined ? [] : secretReferencesInSettings(driver.configSchema, entry.config));

const secretReferencesOf = <R>(
  driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>,
  entry: ProviderInstanceConfig,
): ReadonlyArray<SecretReference> => [
  ...secretReferencesIn(entry.environment ?? []),
  ...configSecretReferences(driversById.get(entry.driver), entry).map(({ reference }) => reference),
];

const withoutSecretReferences = (
  environment: ProviderInstanceEnvironment,
): ResolvedProviderInstanceEnvironment =>
  environment.flatMap((variable) =>
    typeof variable.value === "string" ? [{ ...variable, value: variable.value }] : [],
  );

interface CheckedSecret {
  readonly reference: SecretReference;
  readonly value: string;
}

const sameReference = (a: SecretReference, b: SecretReference) =>
  a.provider === b.provider && a.reference === b.reference;

// `checked` supplies its reference's value instead of the resolver, which a concurrent refresh
// may have re-read since the check.
const readInstanceSecrets = Effect.fn("ProviderInstanceRegistry.readInstanceSecrets")(function* <R>(
  driver: AnyProviderDriver<R> | undefined,
  entry: ProviderInstanceConfig,
  checked?: CheckedSecret,
) {
  const variables = entry.environment ?? [];
  const configFields = configSecretReferences(driver, entry);
  const references = [
    ...secretReferencesIn(variables),
    ...configFields.map(({ reference }) => reference),
  ];
  const isChecked = (reference: SecretReference) =>
    checked !== undefined && sameReference(reference, checked.reference);
  const toRead = references.filter((reference) => !isChecked(reference));
  const read =
    toRead.length === 0 ? [] : yield* (yield* SecretResolver.SecretResolver).read(toRead);
  let readIndex = 0;
  const values = references.map((reference) =>
    isChecked(reference) ? checked?.value : read[readIndex++],
  );
  const unreadable: Array<string> = [];
  let index = 0;
  // An empty secret reads as unreadable, so a driver cannot fall back to an inherited credential.
  const next = () => {
    const secret = values[index++];
    return secret === undefined || secret.trim() === "" ? undefined : secret;
  };
  const environment: ResolvedProviderInstanceEnvironment = variables.flatMap((variable) => {
    if (typeof variable.value === "string") return [{ ...variable, value: variable.value }];
    const secret = next();
    if (secret === undefined) {
      unreadable.push(variable.name);
      return [];
    }
    return [{ ...variable, value: secret, sensitive: true }];
  });
  const config = configFields.flatMap(({ field, key }) => {
    const secret = next();
    if (secret !== undefined) return [{ field, key, value: secret }];
    unreadable.push(field);
    return [];
  });
  const secrets: InstanceSecrets = { environment, config };
  return { secrets, unreadable };
});

// Replaces only the checked reference's value in the secrets a live instance already holds, so
// another reference whose read failed earlier is not read again and does not park the instance.
const carryCheckedSecret = <R>(
  driver: AnyProviderDriver<R> | undefined,
  entry: ProviderInstanceConfig,
  current: InstanceSecrets,
  { reference: checked, value }: CheckedSecret,
): InstanceSecrets => {
  const matches = (reference: SecretReference) => sameReference(reference, checked);
  // A live instance resolved every variable in order, so slots line up with the entry's variables
  // by position; names may repeat.
  const variables = entry.environment ?? [];
  const replacedSlots = configSecretReferences(driver, entry).filter(({ reference }) =>
    matches(reference),
  );
  return {
    environment: current.environment.map((variable, index) => {
      const source = variables[index]?.value;
      return source !== undefined && typeof source !== "string" && matches(source)
        ? { ...variable, value }
        : variable;
    }),
    config: current.config.map((slot) =>
      replacedSlots.some(({ field, key }) => field === slot.field && key === slot.key)
        ? { ...slot, value }
        : slot,
    ),
  };
};

/** Conflicting saved flags must preserve any explicit disable. */
const resolveEntryEnabled = (entry: ProviderInstanceConfig, typedConfig: unknown): boolean => {
  const rawConfigEnabled = providerInstanceConfigEnabledFlag(entry.config);
  if (entry.enabled === false || rawConfigEnabled === false) {
    return false;
  }
  return entry.enabled ?? providerInstanceConfigEnabledFlag(typedConfig) ?? true;
};

type BlockedReason = (driver: ProviderDriverKind) => string | undefined;

const driverConfigDecoders = new WeakMap<
  Schema.Top,
  (u: unknown) => Effect.Effect<Readonly<Record<string, unknown>>, Schema.SchemaError>
>();

const decodeDriverConfig = (schema: Schema.Top, raw: unknown) => {
  let decode = driverConfigDecoders.get(schema);
  if (!decode) {
    decode = Schema.decodeUnknownEffect(schema) as (
      u: unknown,
    ) => Effect.Effect<Readonly<Record<string, unknown>>, Schema.SchemaError>;
    driverConfigDecoders.set(schema, decode);
  }
  return decode(raw);
};

// The enabled state `buildEntry` decodes, so a disabled instance never reads its secrets.
const isEntryEnabled = Effect.fn("ProviderInstanceRegistry.isEntryEnabled")(function* <R>(
  driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>,
  entry: ProviderInstanceConfig,
) {
  const driver = driversById.get(entry.driver);
  if (!driver) return false;
  const decoded = yield* decodeDriverConfig(
    driver.configSchema,
    entry.config ?? driver.defaultConfig(),
  ).pipe(Effect.option);
  return Option.isSome(decoded) && resolveEntryEnabled(entry, decoded.value);
});

const unavailableEntry = (
  entry: ProviderInstanceConfig,
  instanceId: ProviderInstanceId,
  reason: string,
  secretsUnreadable?: true,
) =>
  buildUnavailableProviderSnapshot({
    driverKind: entry.driver,
    instanceId,
    displayName: entry.displayName,
    accentColor: entry.accentColor,
    reason,
  }).pipe(
    Effect.map((snapshot) => ({
      kind: "unavailable" as const,
      snapshot,
      ...(secretsUnreadable ? { secretsUnreadable: true as const } : {}),
    })),
  );

const buildEntry = Effect.fn("ProviderInstanceRegistry.buildEntry")(function* <R>(input: {
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly blockedReason: BlockedReason;
  readonly parentScope: Scope.Scope;
  readonly instanceId: ProviderInstanceId;
  readonly rawInstanceId: string;
  readonly entry: ProviderInstanceConfig;
  readonly deferSecrets: boolean;
  readonly carriedSecrets?: InstanceSecrets | undefined;
}): Effect.fn.Return<
  | { readonly kind: "live"; readonly live: LiveEntry }
  | {
      readonly kind: "unavailable";
      readonly snapshot: ServerProvider;
      readonly secretsUnreadable?: true;
    },
  never,
  R | SecretResolver.SecretResolver
> {
  const {
    driversById,
    parentScope,
    instanceId,
    rawInstanceId,
    entry,
    deferSecrets,
    carriedSecrets,
  } = input;
  const blocked = input.blockedReason(entry.driver);
  if (blocked !== undefined) return yield* unavailableEntry(entry, instanceId, blocked);
  const driver = driversById.get(entry.driver);
  if (!driver)
    return yield* unavailableEntry(
      entry,
      instanceId,
      `Driver '${entry.driver}' is not registered in this build.`,
    );
  const decodeResult = yield* decodeDriverConfig(
    driver.configSchema,
    entry.config ?? driver.defaultConfig(),
  ).pipe(Effect.result);
  if (decodeResult._tag === "Failure") {
    const detail = decodeResult.failure.message ?? String(decodeResult.failure);
    yield* Effect.logError("Failed to decode provider instance config", {
      instanceId: rawInstanceId,
      driver: entry.driver,
      detail,
    });
    return yield* unavailableEntry(
      entry,
      instanceId,
      `Invalid config for instance '${rawInstanceId}': ${detail}`,
    );
  }
  const typedConfig = decodeResult.success;
  const enabled = resolveEntryEnabled(entry, typedConfig);
  if (deferSecrets && enabled && secretReferencesOf(driversById, entry).length > 0) {
    return yield* unavailableEntry(entry, instanceId, "Reading secrets…");
  }
  const { secrets, unreadable } = carriedSecrets
    ? { secrets: carriedSecrets, unreadable: [] }
    : enabled
      ? yield* readInstanceSecrets(driver, entry)
      : {
          secrets: { environment: withoutSecretReferences(entry.environment ?? []), config: [] },
          unreadable: [],
        };
  // Starting with a blank credential would fail later or fall back to whatever the server inherited.
  if (unreadable.length > 0) {
    return yield* unavailableEntry(
      entry,
      instanceId,
      `Could not read ${unreadable.join(", ")} from its secret provider. Unlock it, then refresh.`,
      true,
    );
  }
  const childScope = yield* Scope.fork(parentScope);
  const createResult = yield* driver
    .create({
      instanceId,
      displayName: entry.displayName,
      accentColor: entry.accentColor,
      environment: secrets.environment,
      enabled,
      config:
        secrets.config.length === 0
          ? typedConfig
          : withSettingsSecrets(typedConfig, secrets.config),
    })
    .pipe(Effect.provideService(Scope.Scope, childScope), Effect.result);
  if (createResult._tag === "Failure") {
    yield* Effect.logError("Failed to create provider instance", {
      instanceId: rawInstanceId,
      driver: entry.driver,
      detail: createResult.failure.detail,
    });
    yield* Scope.close(childScope, Exit.void).pipe(Effect.ignore);
    return yield* unavailableEntry(
      entry,
      instanceId,
      `Driver '${entry.driver}' failed to create instance: ${createResult.failure.detail}`,
    );
  }
  return {
    kind: "live" as const,
    live: { instance: createResult.success, scope: childScope, entry, secrets },
  };
});

const retireChangedEntries = Effect.fn("ProviderInstanceRegistry.retireChanged")(function* (
  entriesRef: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>,
  previousEntries: ReadonlyMap<ProviderInstanceId, LiveEntry>,
  configMap: ProviderInstanceConfigMap,
  nextKeys: ReadonlySet<ProviderInstanceId>,
  rebuild: ReadonlySet<ProviderInstanceId>,
) {
  // Close changed/removed scopes before replacements to preserve one live scope per id.
  const removedIds: Array<ProviderInstanceId> = [];
  const replacedIds = new Set<ProviderInstanceId>();
  for (const [instanceId, live] of previousEntries) {
    if (!nextKeys.has(instanceId)) {
      removedIds.push(instanceId);
      continue;
    }
    const nextEntry = configMap[instanceId];
    if (
      rebuild.has(instanceId) ||
      (nextEntry !== undefined && !entryEqual(live.entry, nextEntry))
    ) {
      replacedIds.add(instanceId);
    }
  }
  const retiredIds = [...removedIds, ...replacedIds];
  if (retiredIds.length > 0) {
    const remaining = new Map(previousEntries);
    for (const id of retiredIds) remaining.delete(id);
    yield* Ref.set(entriesRef, remaining);
  }
  for (const id of retiredIds) {
    const live = previousEntries.get(id);
    if (live) yield* Scope.close(live.scope, Exit.void).pipe(Effect.ignore);
  }
  return { removedIds, replacedIds };
});

const hasUnavailableChanged = (
  previousUnavailable: ReadonlyMap<ProviderInstanceId, ServerProvider>,
  builtUnavailable: ReadonlyMap<ProviderInstanceId, ServerProvider>,
): boolean =>
  builtUnavailable.size !== previousUnavailable.size ||
  [...builtUnavailable].some(([id, snapshot]) => {
    const prev = previousUnavailable.get(id);
    return prev === undefined || !Equal.equals(prev, snapshot);
  }) ||
  [...previousUnavailable].some(([id]) => !builtUnavailable.has(id));

const makeReconcile = <R>(input: {
  readonly state: RegistryState;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly blockedReason: BlockedReason;
  readonly parentScope: Scope.Scope;
}): ((
  configMap: ProviderInstanceConfigMap,
  rebuild?: ReadonlySet<ProviderInstanceId>,
  deferSecrets?: boolean,
  carried?: ReadonlyMap<ProviderInstanceId, InstanceSecrets>,
) => Effect.Effect<void, never, R | SecretResolver.SecretResolver>) => {
  const { state, driversById, blockedReason, parentScope } = input;
  return Effect.fn("ProviderInstanceRegistry.reconcile")(function* (
    configMap: ProviderInstanceConfigMap,
    rebuild: ReadonlySet<ProviderInstanceId> = new Set(),
    deferSecrets = false,
    carried: ReadonlyMap<ProviderInstanceId, InstanceSecrets> = new Map(),
  ) {
    const previousEntries = yield* Ref.get(state.entries);
    const previousUnavailable = yield* Ref.get(state.unavailable);
    const previousSecretsUnreadable = yield* Ref.get(state.secretsUnreadable);
    const nextRaw = Object.entries(configMap);
    const nextKeys = new Set<ProviderInstanceId>(
      nextRaw.map(([raw]) => ProviderInstanceId.make(raw)),
    );
    const { removedIds, replacedIds } = yield* retireChangedEntries(
      state.entries,
      previousEntries,
      configMap,
      nextKeys,
      rebuild,
    );
    const parkedSnapshot = (instanceId: ProviderInstanceId, entry: ProviderInstanceConfig) => {
      const parked = previousSecretsUnreadable.get(instanceId);
      return !rebuild.has(instanceId) && parked !== undefined && entryEqual(parked, entry)
        ? previousUnavailable.get(instanceId)
        : undefined;
    };
    // Read every secret needed in one batch so a vault unlocks once.
    const references = yield* Effect.forEach(nextRaw, ([rawId, entry]) => {
      const id = ProviderInstanceId.make(rawId);
      const skip =
        (previousEntries.has(id) && !replacedIds.has(id)) ||
        carried.has(id) ||
        parkedSnapshot(id, entry) !== undefined;
      return skip
        ? Effect.succeed([])
        : isEntryEnabled(driversById, entry).pipe(
            Effect.map((on) => (on ? secretReferencesOf(driversById, entry) : [])),
          );
    }).pipe(Effect.map((perEntry) => perEntry.flat()));
    if (references.length > 0 && !deferSecrets)
      yield* (yield* SecretResolver.SecretResolver).read(references);
    const builtEntries = new Map<ProviderInstanceId, LiveEntry>();
    const builtUnavailable = new Map<ProviderInstanceId, ServerProvider>();
    const builtSecretsUnreadable = new Map<ProviderInstanceId, ProviderInstanceConfig>();
    const nextOrder: Array<ProviderInstanceId> = [];
    for (const [rawInstanceId, entry] of nextRaw) {
      const instanceId = ProviderInstanceId.make(rawInstanceId);
      nextOrder.push(instanceId);
      const existing = previousEntries.get(instanceId);
      if (existing !== undefined && !replacedIds.has(instanceId)) {
        builtEntries.set(instanceId, existing);
        continue;
      }
      const parked = parkedSnapshot(instanceId, entry);
      if (parked !== undefined) {
        builtUnavailable.set(instanceId, parked);
        builtSecretsUnreadable.set(instanceId, entry);
        continue;
      }
      const result = yield* buildEntry({
        driversById,
        blockedReason,
        parentScope,
        instanceId,
        rawInstanceId,
        entry,
        deferSecrets,
        carriedSecrets: carried.get(instanceId),
      });
      if (result.kind === "live") builtEntries.set(instanceId, result.live);
      else {
        builtUnavailable.set(instanceId, result.snapshot);
        if (result.secretsUnreadable) builtSecretsUnreadable.set(instanceId, entry);
      }
    }
    const previousOrder = [...previousEntries.keys()];
    const orderChanged =
      previousOrder.length !== nextOrder.length ||
      previousOrder.some((id, i) => id !== nextOrder[i]);
    const entriesChanged =
      orderChanged ||
      removedIds.length > 0 ||
      replacedIds.size > 0 ||
      builtEntries.size !== previousEntries.size;
    const unavailableChanged = hasUnavailableChanged(previousUnavailable, builtUnavailable);
    yield* Ref.set(state.entries, builtEntries);
    yield* Ref.set(state.unavailable, builtUnavailable);
    yield* Ref.set(state.secretsUnreadable, builtSecretsUnreadable);
    if (entriesChanged || unavailableChanged) yield* PubSub.publish(state.changes, undefined);
  });
};

const makeReloadWhere = <R>(ctx: {
  readonly entries: Ref.Ref<ReadonlyMap<ProviderInstanceId, LiveEntry>>;
  readonly configMapRef: Ref.Ref<ProviderInstanceConfigMap>;
  readonly driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>;
  readonly semaphore: Semaphore.Semaphore;
  readonly driverContext: Context.Context<R | SecretResolver.SecretResolver>;
  readonly reconcileWithR: ReturnType<typeof makeReconcile<R>>;
}) =>
  Effect.fn("ProviderInstanceRegistry.reloadWhere")(
    function* (
      select: (rawInstanceId: string, entry: ProviderInstanceConfig) => boolean,
      checked?: CheckedSecret,
    ) {
      const configMap = yield* Ref.get(ctx.configMapRef);
      const targets = yield* Effect.filter(Object.entries(configMap), ([rawId, entry]) =>
        select(rawId, entry) && secretReferencesOf(ctx.driversById, entry).length > 0
          ? isEntryEnabled(ctx.driversById, entry)
          : Effect.succeed(false),
      );
      if (targets.length === 0) return [];
      if (checked === undefined) {
        const resolver = yield* SecretResolver.SecretResolver;
        const refs = targets.flatMap(([, entry]) => secretReferencesOf(ctx.driversById, entry));
        yield* resolver.invalidate(refs);
        yield* resolver.read(refs);
      }
      const live = yield* Ref.get(ctx.entries);
      const rebuild = new Set<ProviderInstanceId>();
      const carried = new Map<ProviderInstanceId, InstanceSecrets>();
      for (const [rawId, entry] of targets) {
        const instanceId = ProviderInstanceId.make(rawId);
        const current = live.get(instanceId);
        if (current === undefined) {
          rebuild.add(instanceId);
          if (checked !== undefined) {
            const { secrets, unreadable } = yield* readInstanceSecrets(
              ctx.driversById.get(entry.driver),
              entry,
              checked,
            );
            if (unreadable.length === 0) carried.set(instanceId, secrets);
          }
          continue;
        }
        if (checked !== undefined) {
          const secrets = carryCheckedSecret(
            ctx.driversById.get(entry.driver),
            current.entry,
            current.secrets,
            checked,
          );
          if (!Equal.equals(secrets, current.secrets)) {
            rebuild.add(current.instance.instanceId);
            carried.set(current.instance.instanceId, secrets);
          }
          continue;
        }
        const { secrets, unreadable } = yield* readInstanceSecrets(
          ctx.driversById.get(entry.driver),
          entry,
        );
        // A failed re-read keeps the working instance and the value it already holds.
        if (unreadable.length === 0 && !Equal.equals(secrets, current.secrets))
          rebuild.add(current.instance.instanceId);
      }
      yield* ctx.reconcileWithR(configMap, rebuild, false, carried);
      return targets.map(([rawId]) => ProviderInstanceId.make(rawId));
    },
    (effect) => ctx.semaphore.withPermits(1)(effect),
    Effect.provideContext(ctx.driverContext),
  );

export const makeProviderInstanceRegistry = Effect.fn(
  "ProviderInstanceRegistry.makeProviderInstanceRegistry",
)(function* <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
  /** A reason to show instead of running a driver, such as an administrator's policy. */
  readonly blockedReason?: BlockedReason | undefined;
}): Effect.fn.Return<
  {
    readonly registry: ProviderInstanceRegistry["Service"];
    readonly mutator: ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutatorShape;
  },
  never,
  R | SecretResolver.SecretResolver | Scope.Scope
> {
  const driversById = new Map<ProviderDriverKind, AnyProviderDriver<R>>(
    input.drivers.map((d) => [d.driverKind, d]),
  );
  // Capture enclosing scope so reconciles attach child scopes to the registry's scope, not the caller's.
  const parentScope = yield* Scope.Scope;
  const driverContext = yield* Effect.context<R | SecretResolver.SecretResolver>();
  const entries = yield* Ref.make<ReadonlyMap<ProviderInstanceId, LiveEntry>>(new Map());
  const unavailable = yield* Ref.make<ReadonlyMap<ProviderInstanceId, ServerProvider>>(new Map());
  const secretsUnreadable = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, ProviderInstanceConfig>
  >(new Map());
  const changes = yield* PubSub.unbounded<void>();
  yield* Effect.addFinalizer(() => PubSub.shutdown(changes));

  const reconcileWithR = makeReconcile({
    state: { entries, unavailable, secretsUnreadable, changes },
    driversById,
    blockedReason: input.blockedReason ?? (() => undefined),
    parentScope,
  });
  const configMapRef = yield* Ref.make(input.configMap);
  const semaphore = yield* Semaphore.make(1);
  const reloadWhere = makeReloadWhere({
    entries,
    configMapRef,
    driversById,
    semaphore,
    driverContext,
    reconcileWithR,
  });
  const runStartupReconcile = semaphore.withPermits(1)(
    Ref.set(configMapRef, input.configMap).pipe(
      Effect.andThen(reconcileWithR(input.configMap, new Set(), true)),
      Effect.provideContext(driverContext),
    ),
  );
  yield* runStartupReconcile;

  const startupReferences = yield* Effect.filter(Object.entries(input.configMap), ([, entry]) =>
    secretReferencesOf(driversById, entry).length > 0
      ? isEntryEnabled(driversById, entry)
      : Effect.succeed(false),
  ).pipe(
    Effect.map((targets) => targets.flatMap(([, entry]) => secretReferencesOf(driversById, entry))),
  );
  if (startupReferences.length > 0) {
    yield* Effect.gen(function* () {
      yield* (yield* SecretResolver.SecretResolver).read(startupReferences);
      yield* semaphore.withPermits(1)(
        Effect.suspend(() => Ref.get(configMapRef)).pipe(
          Effect.flatMap((cur) => (cur === input.configMap ? reconcileWithR(cur) : Effect.void)),
        ),
      );
    }).pipe(Effect.provideContext(driverContext), Effect.forkScoped);
  }

  return {
    registry: {
      getInstance: (id) => Ref.get(entries).pipe(Effect.map((map) => map.get(id)?.instance)),
      listInstances: Ref.get(entries).pipe(
        Effect.map(
          (map) =>
            Array.from(map.values(), (live) => live.instance) as ReadonlyArray<ProviderInstance>,
        ),
      ),
      listUnavailable: Ref.get(unavailable).pipe(
        Effect.map((map) => Array.from(map.values()) as ReadonlyArray<ServerProvider>),
      ),
      get streamChanges() {
        return Stream.fromPubSub(changes);
      },
      get subscribeChanges() {
        return PubSub.subscribe(changes);
      },
    },
    mutator: {
      reconcile: (configMap) =>
        semaphore.withPermits(1)(
          Ref.set(configMapRef, configMap).pipe(
            Effect.andThen(reconcileWithR(configMap)),
            Effect.provideContext(driverContext),
          ),
        ),
      reloadSecrets: (instanceId) =>
        reloadWhere((rawId) => instanceId === undefined || rawId === instanceId, undefined).pipe(
          Effect.asVoid,
        ),
      rebuild: (instanceIds) =>
        semaphore.withPermits(1)(
          Ref.get(configMapRef).pipe(
            Effect.flatMap((configMap) => reconcileWithR(configMap, new Set(instanceIds))),
            Effect.provideContext(driverContext),
          ),
        ),
      applySecret: (reference, value) =>
        reloadWhere(
          (_, entry) =>
            secretReferencesOf(driversById, entry).some((c) => sameReference(c, reference)),
          { reference, value },
        ),
    },
  };
});

export const layer = <R>(input: {
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  readonly configMap: ProviderInstanceConfigMap;
  readonly blockedReason?: BlockedReason | undefined;
}): Layer.Layer<
  ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
  never,
  R | SecretResolver.SecretResolver
> =>
  Layer.effectContext(
    makeProviderInstanceRegistry(input).pipe(
      Effect.map(({ registry, mutator }) =>
        Context.make(ProviderInstanceRegistry, registry).pipe(
          Context.add(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator, mutator),
        ),
      ),
    ),
  ) as Layer.Layer<
    ProviderInstanceRegistry | ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator,
    never,
    R | SecretResolver.SecretResolver
  >;
