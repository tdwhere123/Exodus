import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as RcMap from "effect/RcMap";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

export type BuiltInAppId =
  | "preview"
  | "device"
  | "terminal"
  | "speech"
  | "documents"
  | "workspace-files"
  | "source-control"
  | "workflow";

export class BuiltInAppActivationError extends Schema.TaggedError<
  BuiltInAppActivationError,
  { readonly brand: unique symbol }
>()("BuiltInAppActivationError", {
  appId: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Failed to activate built-in app '${this.appId}'.`;
  }
}

export type BuiltInAppServices = Context.Context<never>;
export type BuiltInAppLayer = Layer.Layer<never, BuiltInAppActivationError>;

export const wrapLazyAppLayer =
  <ROut, E, RIn>(
    load: () => Promise<Layer.Layer<ROut, E, RIn>>,
  ): (() => Promise<BuiltInAppLayer>) =>
  async () =>
    (await load()) as unknown as BuiltInAppLayer;

export interface BuiltInAppDescriptor<Id extends BuiltInAppId = BuiltInAppId> {
  readonly id: Id;
  readonly idleTtl: Duration.Duration;
  readonly lazyLayer: () => Promise<BuiltInAppLayer>;
  readonly sharedResources?: ReadonlyArray<string>;
  readonly description?: string;
}

export interface BuiltInAppActivationStats {
  readonly activations: number;
  readonly failures: number;
  readonly active: boolean;
}

export interface BuiltInAppLifecycleObserver {
  readonly onActivate: (services: BuiltInAppServices) => Effect.Effect<void>;
  readonly onDeactivate: () => Effect.Effect<void>;
}

export interface BuiltInAppRegistryShape {
  readonly descriptors: ReadonlyMap<BuiltInAppId, BuiltInAppDescriptor>;
  readonly provideHostContext: (context: Context.Context<never>) => Effect.Effect<void>;
  readonly acquire: (
    id: BuiltInAppId,
  ) => Effect.Effect<BuiltInAppServices, BuiltInAppActivationError, Scope.Scope>;
  readonly withService: <I, S, A, E, R>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    use: (service: S) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, Exclude<R, Scope.Scope>>;
  readonly acquireService: <I, S>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
  ) => Effect.Effect<S, never, Scope.Scope>;
  readonly streamService: <I, S, A, E>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    select: (service: S) => Stream.Stream<A, E>,
  ) => Stream.Stream<A, E>;
  readonly passiveStream: <I, S, A, E>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    select: (service: S) => Stream.Stream<A, E>,
  ) => Stream.Stream<A, E>;
  readonly passiveSubscribe: <I, S>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    subscribe: (service: S) => Effect.Effect<void, never, Scope.Scope>,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly observeLifecycle: (
    id: BuiltInAppId,
    observer: BuiltInAppLifecycleObserver,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly peekSync: <I, S>(id: BuiltInAppId, tag: Context.Service<I, S>) => Option.Option<S>;
  readonly peekService: <I, S>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
  ) => Effect.Effect<Option.Option<S>>;
  readonly isActive: (id: BuiltInAppId) => Effect.Effect<boolean>;
  readonly stats: (id: BuiltInAppId) => Effect.Effect<BuiltInAppActivationStats>;
  readonly invalidate: (id: BuiltInAppId) => Effect.Effect<void>;
}

export class BuiltInAppRegistry extends Context.Service<
  BuiltInAppRegistry,
  BuiltInAppRegistryShape
>()("@exodus/server/composition/runtime/builtInApps/BuiltInAppRegistry") {}

export const makeBuiltInAppRegistry = Effect.fn("BuiltInAppRegistry.make")(function* (
  descriptors: ReadonlyArray<BuiltInAppDescriptor>,
) {
  const descriptorMap = new Map<BuiltInAppId, BuiltInAppDescriptor>(
    descriptors.map((descriptor) => [descriptor.id, descriptor]),
  );
  const ambientContext = yield* Effect.context<never>();
  let hostContext: Context.Context<never> = ambientContext;
  type AppPublication = { readonly services: BuiltInAppServices };
  const activeMap = new Map<BuiltInAppId, AppPublication>();
  const observersMap = new Map<BuiltInAppId, Set<BuiltInAppLifecycleObserver>>();
  const statsMap = new Map<BuiltInAppId, { activations: number; failures: number }>();

  for (const descriptor of descriptors) {
    observersMap.set(descriptor.id, new Set());
    statsMap.set(descriptor.id, { activations: 0, failures: 0 });
  }

  const getStatsRecord = (id: BuiltInAppId) => {
    let record = statsMap.get(id);
    if (record === undefined) {
      record = { activations: 0, failures: 0 };
      statsMap.set(id, record);
    }
    return record;
  };

  let rcMap!: RcMap.RcMap<BuiltInAppId, BuiltInAppServices, BuiltInAppActivationError>;

  const lookup = Effect.fn("BuiltInAppRegistry.lookup")(function* (id: BuiltInAppId) {
    const descriptor = descriptorMap.get(id);
    if (descriptor === undefined) {
      return yield* new BuiltInAppActivationError({
        appId: id,
        cause: new Error(`Unknown built-in app descriptor '${id}'`),
      });
    }
    const stat = getStatsRecord(id);
    stat.activations += 1;

    const entryScope = yield* Effect.scope;
    const callerContext = yield* Effect.context<never>();
    const effectiveContext = Context.merge(hostContext, callerContext);

    let publication: AppPublication | undefined;
    yield* Scope.addFinalizer(
      entryScope,
      Effect.suspend(() => {
        // A previous lookup may finish teardown after its replacement has published.
        if (publication === undefined || activeMap.get(id) !== publication) return Effect.void;
        activeMap.delete(id);
        const observers = [...(observersMap.get(id) ?? [])];
        return Effect.forEach(
          observers,
          (obs) =>
            Effect.suspend(() =>
              activeMap.has(id) ? Effect.void : obs.onDeactivate().pipe(Effect.ignore),
            ),
          { discard: true },
        );
      }),
    );

    const exit = yield* Effect.exit(
      Effect.gen(function* () {
        const layer = yield* Effect.tryPromise({
          try: descriptor.lazyLayer,
          catch: (cause) => new BuiltInAppActivationError({ appId: id, cause }),
        });
        return yield* Layer.build(layer).pipe(
          Effect.provide(effectiveContext),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.fail(new BuiltInAppActivationError({ appId: id, cause: Cause.squash(cause) })),
          ),
        );
      }),
    );

    if (Exit.isFailure(exit)) {
      if (!Cause.hasInterruptsOnly(exit.cause)) {
        stat.failures += 1;
        // Evict before Deferred resolves so waiters fail without poisoning subsequent retries.
        yield* RcMap.invalidate(rcMap, id);
      }
      return yield* Effect.failCause(exit.cause);
    }

    const builtServices = exit.value as BuiltInAppServices;
    publication = { services: builtServices };
    activeMap.set(id, publication);
    const observers = [...(observersMap.get(id) ?? [])];
    if (observers.length > 0) {
      yield* Effect.forEach(observers, (obs) => obs.onActivate(builtServices).pipe(Effect.ignore), {
        discard: true,
      });
      // Give newly forked passive stream forwarders a turn to attach to underlying PubSubs
      // before returning the service to the first caller.
      yield* Effect.yieldNow;
    }
    return builtServices;
  });

  rcMap = yield* RcMap.make({
    lookup,
    idleTimeToLive: (id) => descriptorMap.get(id)?.idleTtl ?? Duration.minutes(5),
  });

  const provideHostContext: BuiltInAppRegistryShape["provideHostContext"] = (context) =>
    Effect.sync(() => {
      hostContext = Context.merge(hostContext, context);
    });

  const acquire: BuiltInAppRegistryShape["acquire"] = (id) => RcMap.get(rcMap, id);

  const withService: BuiltInAppRegistryShape["withService"] = (id, tag, use) =>
    Effect.scoped(
      acquire(id).pipe(
        Effect.orDie,
        Effect.flatMap((ctx) => use(Context.getUnsafe(ctx, tag))),
      ),
    );

  const acquireService: BuiltInAppRegistryShape["acquireService"] = (id, tag) =>
    acquire(id).pipe(
      Effect.orDie,
      Effect.map((ctx) => Context.getUnsafe(ctx, tag)),
    );

  const streamService: BuiltInAppRegistryShape["streamService"] = (id, tag, select) =>
    Stream.unwrap(acquireService(id, tag).pipe(Effect.map(select)));

  const observeLifecycle: BuiltInAppRegistryShape["observeLifecycle"] = Effect.fn(
    "BuiltInAppRegistry.observeLifecycle",
  )(function* (id, observer) {
    let set = observersMap.get(id);
    if (set === undefined) {
      set = new Set();
      observersMap.set(id, set);
    }
    const observers = set;
    yield* Effect.acquireRelease(
      Effect.gen(function* () {
        observers.add(observer);
        const active = activeMap.get(id);
        if (active !== undefined) {
          yield* Effect.suspend(() => observer.onActivate(active.services)).pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                observers.delete(observer);
              }),
            ),
          );
        }
        return observer;
      }),
      (obs) =>
        Effect.gen(function* () {
          observers.delete(obs);
          yield* obs.onDeactivate();
        }),
    );
  });

  const passiveStream: BuiltInAppRegistryShape["passiveStream"] = <I, S, A, E>(
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    select: (service: S) => Stream.Stream<A, E>,
  ): Stream.Stream<A, E> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<A, E | Cause.Done>();
        const scope = yield* Effect.scope;
        let activeFiber: Fiber.Fiber<void, never> | undefined;

        const stopInner = Effect.gen(function* () {
          const current = activeFiber;
          activeFiber = undefined;
          if (current !== undefined) {
            yield* Fiber.interrupt(current);
          }
        });

        yield* observeLifecycle(id, {
          onActivate: Effect.fn("BuiltInAppRegistry.passiveStream.onActivate")(function* (ctx) {
            yield* stopInner;
            const stream = select(Context.getUnsafe(ctx, tag));
            activeFiber = yield* stream.pipe(
              Stream.runForEach((value) => Queue.offer(queue, value).pipe(Effect.asVoid)),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause) ? Effect.void : Queue.failCause(queue, cause),
              ),
              Effect.asVoid,
              Effect.forkIn(scope),
            );
          }),
          onDeactivate: () => stopInner,
        });

        yield* Scope.addFinalizer(scope, Queue.shutdown(queue));
        return Stream.fromQueue(queue);
      }),
    );

  const passiveSubscribe: BuiltInAppRegistryShape["passiveSubscribe"] = Effect.fn(
    "BuiltInAppRegistry.passiveSubscribe",
  )(function* (id, tag, subscribe) {
    let activeScope: Scope.Closeable | undefined;
    const stopInner = Effect.gen(function* () {
      const current = activeScope;
      activeScope = undefined;
      if (current !== undefined) {
        yield* Scope.close(current, Exit.void);
      }
    });
    yield* observeLifecycle(id, {
      onActivate: Effect.fn("BuiltInAppRegistry.passiveSubscribe.onActivate")(function* (ctx) {
        yield* stopInner;
        const nextScope = Scope.makeUnsafe();
        activeScope = nextScope;
        yield* subscribe(Context.getUnsafe(ctx, tag)).pipe(
          Effect.ignoreCause({ log: true }),
          Effect.provideService(Scope.Scope, nextScope),
        );
      }),
      onDeactivate: () => stopInner,
    });
  });

  const peekSync: BuiltInAppRegistryShape["peekSync"] = (id, tag) => {
    const active = activeMap.get(id);
    return active === undefined ? Option.none() : Context.getOption(active.services, tag);
  };

  const peekService: BuiltInAppRegistryShape["peekService"] = (id, tag) =>
    Effect.sync(() => peekSync(id, tag));

  const isActive: BuiltInAppRegistryShape["isActive"] = (id) =>
    Effect.sync(() => activeMap.has(id));

  const stats: BuiltInAppRegistryShape["stats"] = (id) =>
    Effect.sync(() => {
      const stat = getStatsRecord(id);
      return {
        activations: stat.activations,
        failures: stat.failures,
        active: activeMap.has(id),
      };
    });

  const invalidate: BuiltInAppRegistryShape["invalidate"] = (id) => RcMap.invalidate(rcMap, id);

  return BuiltInAppRegistry.of({
    descriptors: descriptorMap,
    provideHostContext,
    acquire,
    withService,
    acquireService,
    streamService,
    passiveStream,
    passiveSubscribe,
    observeLifecycle,
    peekSync,
    peekService,
    isActive,
    stats,
    invalidate,
  });
});

export const layerFromDescriptors = (descriptors: ReadonlyArray<BuiltInAppDescriptor>) =>
  Layer.effect(BuiltInAppRegistry, makeBuiltInAppRegistry(descriptors));
