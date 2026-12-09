import * as HostProcess from "@exodus/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import type { LocalPiRootIdentity } from "@exodus/provider-core/server/ProviderHost";
import * as Effect from "effect/Effect";
import { fixture, launch, layer } from "../../testkit/pi/piGuardedSession.testkit.ts";

it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux" || !!process.env.EXODUS_TEST_PI_EXECUTABLE)(
  "the real guarded pinned Pi registers its own child and releases it on close",
  () =>
    Effect.gen(function* () {
      const roots = new Map<number, LocalPiRootIdentity>();
      const suite = yield* fixture([], {
        trackLocalPiRoot: (root) =>
          Effect.sync(() => {
            roots.set(root.pid, root);
            return Effect.sync(() => void roots.delete(root.pid));
          }),
      });
      yield* Effect.gen(function* () {
        const execution = yield* launch(suite);
        const identity = roots.get(suite.harness.launches.at(-1)?.pid ?? -1);
        expect(identity).toMatchObject({
          threadId: execution.snapshot.t3ThreadId,
          bindingId: execution.snapshot.bindingId,
          bindingGeneration: execution.snapshot.bindingGeneration,
        });
        expect(roots.size).toBe(1);
      }).pipe(Effect.scoped);
      expect(roots.size).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
