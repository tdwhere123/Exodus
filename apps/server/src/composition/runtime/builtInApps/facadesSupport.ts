import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import {
  BuiltInAppRegistry,
  makeBuiltInAppRegistry,
  type BuiltInAppDescriptor,
  type BuiltInAppId,
  type BuiltInAppRegistryShape,
} from "./BuiltInAppRegistry.ts";

type IsPlainEffectMethod<T> = T extends (
  ...args: never[]
) => Effect.Effect<infer _A, infer _E, infer R>
  ? [R] extends [never]
    ? true
    : false
  : false;

export type SpecialFacadeKeys<S extends object> = {
  [K in keyof S]-?: IsPlainEffectMethod<S[K]> extends true ? never : K;
}[keyof S];

/** Construct an Effect Context.Service key without runtime-importing the implementing module. */
export const serviceTag = <ServiceTag extends Context.Service<any, any>>(key: string): ServiceTag =>
  Context.Service<any, any>(key) as unknown as ServiceTag;

export function createLazyServiceFacade<I, S extends object>(
  registry: BuiltInAppRegistryShape,
  id: BuiltInAppId,
  tag: Context.Service<I, S>,
  special: { [K in SpecialFacadeKeys<S>]: S[K] } & Partial<S>,
): S {
  return new Proxy(special as unknown as S, {
    get(target, prop, receiver) {
      if (typeof prop === "symbol" || prop === "then" || prop === "inspect" || prop === "toJSON") {
        return Reflect.get(target, prop, receiver);
      }
      if (Object.hasOwn(target, prop)) {
        return Reflect.get(target, prop, receiver);
      }
      return (...args: ReadonlyArray<unknown>) =>
        registry.withService(id, tag, (service) => {
          const method = service[prop as keyof S] as unknown as (
            ...callArgs: Array<unknown>
          ) => Effect.Effect<never>;
          return method.apply(service, [...args]);
        });
    },
  });
}

export const lazyEffectValue = <I, S, A, E>(
  registry: BuiltInAppRegistryShape,
  id: BuiltInAppId,
  tag: Context.Service<I, S>,
  select: (service: S) => Effect.Effect<A, E>,
): Effect.Effect<A, E> => Effect.suspend(() => registry.withService(id, tag, select));

export const lazyScopedEffectValue = <I, S, A, E>(
  registry: BuiltInAppRegistryShape,
  id: BuiltInAppId,
  tag: Context.Service<I, S>,
  select: (service: S) => Effect.Effect<A, E, Scope.Scope>,
): Effect.Effect<A, E, Scope.Scope> =>
  registry.acquireService(id, tag).pipe(Effect.flatMap(select));

export const lazyContextMethod =
  <I, S, Args extends ReadonlyArray<unknown>, A, E, R>(
    registry: BuiltInAppRegistryShape,
    id: BuiltInAppId,
    tag: Context.Service<I, S>,
    select: (service: S) => (...args: Args) => Effect.Effect<A, E, R>,
  ) =>
  (...args: Args): Effect.Effect<A, E, R> =>
    Effect.gen(function* () {
      const context = yield* Effect.context<R>();
      return yield* registry.withService(id, tag, (service) =>
        select(service)(...args).pipe(Effect.provide(context)),
      );
    });

export const dormantNoOpEffect = <I, S, A, E>(
  registry: BuiltInAppRegistryShape,
  id: BuiltInAppId,
  tag: Context.Service<I, S>,
  fallback: () => Effect.Effect<A, E>,
  runActive: (service: S) => Effect.Effect<A, E>,
): Effect.Effect<A, E> =>
  Effect.suspend(() =>
    Option.isSome(registry.peekSync(id, tag))
      ? registry.withService(id, tag, runActive)
      : fallback(),
  );

export const passiveScopedStream = <I, S, A>(
  registry: BuiltInAppRegistryShape,
  id: BuiltInAppId,
  tag: Context.Service<I, S>,
  select: (service: S) => Effect.Effect<Stream.Stream<A>, never, Scope.Scope>,
): Effect.Effect<Stream.Stream<A>, never, Scope.Scope> =>
  Effect.succeed(registry.passiveStream(id, tag, (service) => Stream.unwrap(select(service))));

export const resolveOrStandaloneRegistry = Effect.fn("BuiltInAppRegistry.resolveOrStandalone")(
  function* (fallbackDescriptors: () => ReadonlyArray<BuiltInAppDescriptor>) {
    const existing = yield* Effect.serviceOption(BuiltInAppRegistry);
    if (Option.isSome(existing)) return existing.value;
    // Standalone test runtimes build a scoped registry for just the needed built-in descriptor(s).
    return yield* makeBuiltInAppRegistry(fallbackDescriptors());
  },
);

export const makeLazyAppLayer = <ServiceTag extends Context.Service<any, any>>(
  tag: ServiceTag,
  fallbackDescriptors: () => ReadonlyArray<BuiltInAppDescriptor>,
  buildFacade: (
    registry: BuiltInAppRegistryShape,
  ) => Effect.Effect<Context.Service.Shape<ServiceTag>, never, Scope.Scope>,
) =>
  Layer.effect(
    tag,
    // A standalone registry must live as long as the facade that acquires its services.
    resolveOrStandaloneRegistry(fallbackDescriptors).pipe(Effect.flatMap(buildFacade)),
  ) as Layer.Layer<Context.Service.Identifier<ServiceTag>>;

export const layerRegisterHostContext = Layer.effectDiscard(
  Effect.gen(function* () {
    const registry = yield* Effect.serviceOption(BuiltInAppRegistry);
    if (Option.isNone(registry)) return;
    const context = yield* Effect.context<never>();
    yield* registry.value.provideHostContext(context);
  }),
);
