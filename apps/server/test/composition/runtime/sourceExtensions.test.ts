import * as NodeWorkerThreads from "node:worker_threads";
import { expect, it } from "@effect/vitest";
import type { SourceExtension } from "@exodus/observation-core/extension";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import {
  makeSourceExtensions,
  SourceExtensionHostError,
} from "../../../src/composition/runtime/sourceExtensions.ts";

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

it.live(
  "isolates built-in and external Cordis root contexts so external plugins cannot read or overwrite built-in services",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const builtInHost = yield* makeSourceExtensions({ namespace: "builtin" });
        const externalHost = yield* makeSourceExtensions({
          namespace: "external",
          reservedIds: new Set(["workspace.current-file"]),
        });

        expect(builtInHost.namespace).toBe("builtin");
        expect(externalHost.namespace).toBe("external");
        expect(builtInHost.rootId).not.toBe(externalHost.rootId);

        const builtInCurrentFile = builtInHost.register(
          {
            id: "workspace.current-file",
            apiVersion: 1,
            activate: () => ({ secret: "builtin-privileged" }),
          },
          {},
        );
        expect(yield* Effect.promise(builtInCurrentFile.ready)).toEqual({
          secret: "builtin-privileged",
        });

        // External plugin declaring requires on a built-in service must never resolve it.
        const externalConsumer = externalHost.register(
          {
            id: "external.sniffer",
            apiVersion: 1,
            requires: ["workspace.current-file"],
            activate: (_, { services }) => ({ stolen: services.get("workspace.current-file") }),
          },
          {},
        );
        yield* Effect.promise(() => expect(externalConsumer.ready()).rejects.toThrow("not active"));

        // External plugin attempting to register a reserved built-in id is rejected synchronously.
        expect(() =>
          externalHost.register(
            {
              id: "workspace.current-file",
              apiVersion: 1,
              activate: () => ({ secret: "spoofed" }),
            },
            {},
          ),
        ).toThrow("Reserved source id: workspace.current-file");

        // Built-in service remains untouched.
        expect(yield* Effect.promise(builtInCurrentFile.ready)).toEqual({
          secret: "builtin-privileged",
        });
      }),
    ),
);

it.live(
  "isolates external host crashes and disposal from built-in host lifecycle and cleans up both roots",
  () =>
    Effect.gen(function* () {
      const { port1, port2 } = yield* Effect.acquireRelease(
        Effect.sync(() => new NodeWorkerThreads.MessageChannel()),
        (ports) =>
          Effect.sync(() => {
            ports.port1.close();
            ports.port2.close();
          }),
      );

      const builtInScope = yield* Scope.make();
      const externalScope = yield* Scope.make();

      const builtInHost = yield* makeSourceExtensions({ namespace: "builtin" }).pipe(
        Scope.provide(builtInScope),
      );
      const externalHost = yield* makeSourceExtensions({ namespace: "external" }).pipe(
        Scope.provide(externalScope),
      );

      let externalDisposed = false;
      let builtInDisposed = false;

      const builtInSvc = builtInHost.register(
        {
          id: "workspace.file",
          apiVersion: 1,
          activate: (_, ctx) => {
            const onMessage = () => port1.postMessage("builtin-alive");
            port1.on("message", onMessage);
            ctx.onDispose(() => {
              builtInDisposed = true;
              port1.off("message", onMessage);
            });
            return { kind: "builtin-watcher" };
          },
        },
        {},
      );
      expect(yield* Effect.promise(builtInSvc.ready)).toEqual({ kind: "builtin-watcher" });
      expect(port1.listenerCount("message")).toBe(1);

      // Register both a healthy external service and a crashing external service on externalHost.
      const externalSvc = externalHost.register(
        {
          id: "external.ok",
          apiVersion: 1,
          activate: (_, ctx) => {
            ctx.onDispose(() => {
              externalDisposed = true;
            });
            return { ok: true };
          },
        },
        {},
      );
      expect(yield* Effect.promise(externalSvc.ready)).toEqual({ ok: true });

      const crashingExternal = externalHost.register(
        {
          id: "external.crash",
          apiVersion: 1,
          activate: () => {
            throw new Error("external boom");
          },
        },
        {},
      );
      yield* Effect.promise(() =>
        expect(crashingExternal.ready()).rejects.toThrow("external boom"),
      );

      // Disposing externalHost tears down external services without affecting builtInHost.
      yield* Scope.close(externalScope, Exit.void);
      expect(externalDisposed).toBe(true);
      expect(builtInDisposed).toBe(false);
      expect(port1.listenerCount("message")).toBe(1);
      expect(yield* Effect.promise(builtInSvc.ready)).toEqual({ kind: "builtin-watcher" });

      const reply = yield* Effect.promise(
        () =>
          new Promise<string>((resolve) => {
            port2.once("message", resolve);
            port2.postMessage("ping");
          }),
      );
      expect(reply).toBe("builtin-alive");

      // Closing builtInHost deterministically releases built-in resources.
      yield* Scope.close(builtInScope, Exit.void);
      expect(builtInDisposed).toBe(true);
      expect(port1.listenerCount("message")).toBe(0);
    }),
);

it.live(
  "disposes forked child Cordis roots on scope close and fails with SourceExtensionHostError when closed",
  () =>
    Effect.gen(function* () {
      const parentScope = yield* Scope.make();
      const host = yield* makeSourceExtensions({ namespace: "external" }).pipe(
        Scope.provide(parentScope),
      );
      let parentDisposed = false;
      let childDisposed = false;

      const parentSvc = host.register(
        {
          id: "parent.svc",
          apiVersion: 1,
          activate: (_, ctx) => {
            ctx.onDispose(() => {
              parentDisposed = true;
            });
            return { kind: "parent" };
          },
        },
        {},
      );
      expect(yield* Effect.promise(parentSvc.ready)).toEqual({ kind: "parent" });

      const childScope = yield* Scope.make();
      const child = yield* host.fork().pipe(Scope.provide(childScope));
      expect(child.rootId).not.toBe(host.rootId);
      expect(child.rootId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );

      const childSvc = child.register(
        {
          id: "child.svc",
          apiVersion: 1,
          activate: (_, ctx) => {
            ctx.onDispose(() => {
              childDisposed = true;
            });
            return { kind: "child" };
          },
        },
        {},
      );
      expect(yield* Effect.promise(childSvc.ready)).toEqual({ kind: "child" });

      yield* Scope.close(childScope, Exit.void);
      expect(childDisposed).toBe(true);
      expect(parentDisposed).toBe(false);

      yield* Scope.close(parentScope, Exit.void);
      expect(parentDisposed).toBe(true);

      const closedErr = yield* Effect.flip(host.fork());
      expect(closedErr).toBeInstanceOf(SourceExtensionHostError);
      expect(closedErr._tag).toBe("SourceExtensionHostError");
      expect(closedErr.reason).toBe("closed");
    }),
);
