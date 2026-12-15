import type { SourceExtension } from "@exodus/observation-core/extension";
import { Context } from "cordis";
import * as Effect from "effect/Effect";

const key = (id: string) => `exodus.source.v1:${id}`;

export const makeSourceExtensions = Effect.fn("SourceExtensions.open")(function* () {
  let closed = false;
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => new Context()),
    (ctx) =>
      Effect.promise(() => {
        closed = true;
        return ctx.fiber.dispose();
      }),
  );

  function register<Config, Service extends object>(
    source: SourceExtension<Config, Service>,
    initial: Config,
  ) {
    if (closed) throw new Error("Source host closed");
    if (source.apiVersion !== 1) throw new Error("Unsupported source API");
    const dependencies = source.requires ?? [];
    const fiber = root.use(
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
      if (closed || !fiber.isReady) throw new Error("Source not active");
      return root.get(key(source.id)) as Service;
    };
    return {
      ready,
      update: async (config: Config) => {
        await fiber.update(config);
        return ready();
      },
      stop: fiber.dispose,
    };
  }
  return { register };
});
