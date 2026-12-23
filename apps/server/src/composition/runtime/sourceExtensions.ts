import type { SourceExtension } from "@exodus/observation-core/extension";
import { Context } from "cordis";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class SourceExtensionHostError extends Schema.TaggedError<
  SourceExtensionHostError,
  { readonly brand: unique symbol }
>()("SourceExtensionHostError", {
  reason: Schema.Literals(["closed"]),
}) {}

type SourceExtensionNamespace = "builtin" | "external";

interface SourceExtensionsOptions {
  readonly namespace?: SourceExtensionNamespace;
  readonly reservedIds?: ReadonlySet<string>;
}

const makeKey = (namespace: SourceExtensionNamespace) => (id: string) =>
  `exodus.${namespace}.v1:${id}`;

export const makeSourceExtensions = Effect.fn("SourceExtensions.open")(function* (
  options?: SourceExtensionsOptions,
) {
  const namespace: SourceExtensionNamespace = options?.namespace ?? "builtin";
  const reservedIds = options?.reservedIds;
  const key = makeKey(namespace);
  const rootId = uuidV4Unsafe();

  let closed = false;
  const childRoots = new Set<Context>();

  const root = yield* Effect.acquireRelease(
    Effect.sync(() => new Context()),
    (ctx) =>
      Effect.promise(async () => {
        closed = true;
        const children = Array.from(childRoots);
        childRoots.clear();
        await Promise.allSettled(children.map((child) => child.fiber.dispose()));
        await ctx.fiber.dispose();
      }),
  );

  function registerOn(targetRoot: Context, isClosed: () => boolean) {
    return function register<Config, Service extends object>(
      source: SourceExtension<Config, Service>,
      initial: Config,
    ) {
      if (isClosed()) throw new Error("Source host closed");
      if (source.apiVersion !== 1) throw new Error("Unsupported source API");
      if (reservedIds?.has(source.id)) {
        throw new Error(`Reserved source id: ${source.id}`);
      }
      const dependencies = source.requires ?? [];
      const fiber = targetRoot.use(
        {
          name: source.id,
          inject: dependencies.map(key),
          apply(ctx: Context, config: Config) {
            const services = new Map<string, unknown>();
            for (const id of dependencies) services.set(id, ctx.get(key(id)));
            const service = source.activate(config, {
              services,
              onDispose: (release) => {
                ctx.effect(() => release);
              },
            });
            ctx.provide(key(source.id), service);
          },
        },
        initial,
      );

      // Cordis acknowledges a config change before reactivation. A settled
      // dependency wait or a disposed fiber also does not imply readiness.
      const ready = async (): Promise<Service> => {
        await fiber;
        if (isClosed() || !fiber.isReady) throw new Error("Source not active");
        return targetRoot.get(key(source.id)) as Service;
      };
      return {
        ready,
        update: async (config: Config) => {
          await fiber.update(config);
          return ready();
        },
        stop: fiber.dispose,
      };
    };
  }

  const fork = Effect.fn("SourceExtensions.fork")(function* () {
    if (closed) {
      return yield* new SourceExtensionHostError({ reason: "closed" });
    }
    let childClosed = false;
    const childRootId = uuidV4Unsafe();
    const childRoot = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const ctx = new Context();
        childRoots.add(ctx);
        return ctx;
      }),
      (ctx) =>
        Effect.promise(async () => {
          childClosed = true;
          childRoots.delete(ctx);
          await ctx.fiber.dispose();
        }),
    );
    return {
      namespace,
      rootId: childRootId,
      register: registerOn(childRoot, () => closed || childClosed),
    };
  });

  return {
    namespace,
    rootId,
    register: registerOn(root, () => closed),
    fork,
  };
});
