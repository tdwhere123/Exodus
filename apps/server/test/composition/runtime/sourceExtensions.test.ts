import * as NodeWorkerThreads from "node:worker_threads";
import { expect, it } from "@effect/vitest";
import type { SourceExtension } from "@exodus/observation-core/extension";
import * as Effect from "effect/Effect";
import { makeSourceExtensions } from "../../../src/composition/runtime/sourceExtensions.ts";

const provider: SourceExtension<{ revision: number }, { revision: number }> = {
  id: "provider",
  apiVersion: 1,
  activate: ({ revision }) => {
    if (revision < 0) throw new Error("invalid revision");
    return { revision };
  },
};

it.live("withdraws dependent services during failed reload and recovers on valid config", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const host = yield* makeSourceExtensions();
      yield* Effect.promise(async () => {
        const released: unknown[] = [];
        const consumer = host.register(
          {
            id: "consumer",
            apiVersion: 1,
            requires: ["provider"],
            activate: (_, { services, onDispose }) => {
              const dependency = services.get("provider");
              onDispose(async () => {
                await Promise.resolve();
                released.push(dependency);
              });
              return { dependency };
            },
          },
          {},
        );
        await expect(consumer.ready()).rejects.toThrow("not active");
        const source = host.register(provider, { revision: 1 });
        await source.ready();
        expect(await consumer.ready()).toEqual({ dependency: { revision: 1 } });
        const duplicate = host.register(provider, { revision: 3 });
        await expect(duplicate.ready()).rejects.toThrow("registered");
        const sibling = host.register({ ...provider, id: "sibling" }, { revision: 7 });
        await expect(source.update({ revision: -1 })).rejects.toThrow("invalid revision");
        await expect(consumer.ready()).rejects.toThrow("not active");
        expect(await sibling.ready()).toEqual({ revision: 7 });
        expect(released).toEqual([{ revision: 1 }]);
        await source.update({ revision: 2 });
        expect(await consumer.ready()).toEqual({ dependency: { revision: 2 } });
        await source.stop();
        await expect(consumer.ready()).rejects.toThrow("not active");
        expect(released).toEqual([{ revision: 1 }, { revision: 2 }]);
      });
    }),
  ),
);

it.live("releases registrations before the next host starts even after failure", () =>
  Effect.gen(function* () {
    const { port1, port2 } = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeWorkerThreads.MessageChannel()),
      (ports) =>
        Effect.sync(() => {
          ports.port1.close();
          ports.port2.close();
        }),
    );
    for (const revision of [1, 2]) {
      const cycle = Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeSourceExtensions();
          const instance = host.register(
            {
              ...provider,
              activate: (config, ctx) => {
                const respond = () => port1.postMessage(config.revision);
                port1.on("message", respond);
                ctx.onDispose(() => {
                  port1.off("message", respond);
                });
                return provider.activate(config, ctx);
              },
            },
            { revision },
          );
          expect(yield* Effect.promise(instance.ready)).toEqual({ revision });
          expect(port1.listenerCount("message")).toBe(1);
          const reply = yield* Effect.promise(
            () =>
              new Promise<number>((resolve) => {
                port2.once("message", resolve);
                port2.postMessage("read");
              }),
          );
          expect(reply).toBe(revision);
          if (revision === 1) return yield* Effect.fail("host stopped");
        }),
      );
      expect((yield* Effect.result(cycle))._tag).toBe(revision === 1 ? "Failure" : "Success");
      expect(port1.listenerCount("message")).toBe(0);
    }
  }),
);
