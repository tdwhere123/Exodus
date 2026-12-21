import { describe, expect, it } from "@effect/vitest";
import { ModelAuthPort } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import { modelAuthPortDefaultLayer } from "@exodus/provider-core/server/runtimePortLayers";

import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";

describe("ModelAuthPort directory ownership", () => {
  it.effect("shares the gate until the last directory lease closes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const auth = yield* ModelAuthPort;
        const firstScope = yield* Scope.make();
        const secondScope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(firstScope, Exit.void));
        yield* Effect.addFinalizer(() => Scope.close(secondScope, Exit.void));
        const first = yield* auth
          .acquireDirectory("/agent")
          .pipe(Effect.provideService(Scope.Scope, firstScope));
        const second = yield* auth
          .acquireDirectory("/agent")
          .pipe(Effect.provideService(Scope.Scope, secondScope));
        expect(second).toBe(first);
        first.changingCount = 1;
        yield* Scope.close(firstScope, Exit.void);
        const retained = yield* Effect.scoped(auth.acquireDirectory("/agent"));
        expect(retained.changingCount).toBe(1);
        yield* Scope.close(secondScope, Exit.void);
        yield* Effect.scoped(
          Effect.gen(function* () {
            const unwinding = yield* auth.acquireDirectory("/agent");
            expect(unwinding).toBe(first);
            unwinding.changingCount = 0;
          }),
        );
        const replacement = yield* auth.acquireDirectory("/agent");
        expect(replacement).not.toBe(first);
        expect(replacement.changingCount).toBe(0);
      }),
    ).pipe(Effect.provide(modelAuthPortDefaultLayer)),
  );

  it.effect(
    "serializes one directory, allows another, and releases the lock after cancellation and failure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const auth = yield* ModelAuthPort;
          const first = yield* auth.acquireDirectory("/agent");
          const second = yield* auth.acquireDirectory("/other");
          const entered = yield* Deferred.make<void>();
          const acquired = yield* Deferred.make<void>();
          const waitingStarted = yield* Deferred.make<void>();
          const holding = yield* first.semaphore
            .withPermits(1)(Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)))
            .pipe(Effect.forkScoped);
          yield* Deferred.await(entered);
          const waiting = yield* Deferred.succeed(waitingStarted, undefined).pipe(
            Effect.andThen(first.semaphore.withPermits(1)(Deferred.succeed(acquired, undefined))),
            Effect.forkScoped,
          );
          yield* Deferred.await(waitingStarted);
          expect(yield* second.semaphore.withPermits(1)(Effect.succeed("independent"))).toBe(
            "independent",
          );
          expect(yield* Deferred.isDone(acquired)).toBe(false);
          yield* Fiber.interrupt(holding);
          yield* Fiber.join(waiting);
          const failed = yield* first.semaphore
            .withPermits(1)(Effect.fail("denied"))
            .pipe(Effect.exit);
          expect(Exit.isFailure(failed)).toBe(true);
          expect(yield* first.semaphore.withPermits(1)(Effect.succeed("recovered"))).toBe(
            "recovered",
          );
        }),
      ).pipe(Effect.provide(modelAuthPortDefaultLayer)),
  );
});
