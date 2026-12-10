import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

const FOUND_TTL = Duration.hours(1);
const MISSING_TTL = Duration.minutes(1);

interface Entry {
  readonly expiresAt: number;
  readonly version: string | null;
  readonly inFlight?: Deferred.Deferred<Option.Option<string | null>>;
}

export class ProviderLatestVersions extends Context.Service<
  ProviderLatestVersions,
  {
    readonly cached: <E, R>(
      key: string,
      lookup: Effect.Effect<string | null, E, R>,
      options?: { readonly fresh?: boolean },
    ) => Effect.Effect<string | null, E, R>;
    readonly invalidate: (key: string) => Effect.Effect<void>;
    readonly invalidateAll: Effect.Effect<void>;
  }
>()("@exodus/provider-core/server/catalog/ProviderLatestVersions") {}

export const make = Effect.fn("ProviderLatestVersions.make")(function* (
  seed: Iterable<readonly [key: string, version: string | null]> = [],
) {
  const entries = yield* Ref.make(
    new Map<string, Entry>(
      Array.from(seed, ([k, v]) => [k, { version: v, expiresAt: Number.MAX_SAFE_INTEGER }]),
    ),
  );
  const cached: ProviderLatestVersions["Service"]["cached"] = Effect.fn(
    "ProviderLatestVersions.cached",
  )(function* (key, lookup, options) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const inFlight = yield* Deferred.make<Option.Option<string | null>>();
    const pending: Entry = { version: null, expiresAt: 0, inFlight };
    return yield* Effect.acquireUseRelease(
      Ref.modify(entries, (current) => {
        const entry = current.get(key);
        return !options?.fresh && entry && (entry.expiresAt > now || entry.inFlight)
          ? [entry, current]
          : [undefined, new Map(current).set(key, pending)];
      }),
      (existing) =>
        existing === undefined
          ? lookup
          : existing.inFlight
            ? Deferred.await(existing.inFlight).pipe(
                Effect.flatMap((shared) =>
                  Option.isSome(shared)
                    ? Effect.succeed(shared.value)
                    : cached(key, lookup, options),
                ),
              )
            : Effect.succeed(existing.version),
      (existing, exit) => {
        if (existing) return Effect.void;
        const version = Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none();
        return Ref.update(entries, (current) => {
          if (current.get(key) !== pending) return current;
          const next = new Map(current);
          if (Option.isNone(version)) {
            next.delete(key);
            return next;
          }
          const ttl = version.value === null ? MISSING_TTL : FOUND_TTL;
          return next.set(key, { version: version.value, expiresAt: now + Duration.toMillis(ttl) });
        }).pipe(Effect.andThen(Deferred.succeed(inFlight, version)), Effect.asVoid);
      },
    );
  });
  const invalidate: ProviderLatestVersions["Service"]["invalidate"] = Effect.fn(
    "ProviderLatestVersions.invalidate",
  )((key) =>
    Ref.update(entries, (cur) => {
      const next = new Map(cur);
      next.delete(key);
      return next;
    }),
  );
  return ProviderLatestVersions.of({
    cached,
    invalidate,
    invalidateAll: Ref.set(entries, new Map()),
  });
});

export const layer = Layer.effect(ProviderLatestVersions, make());
