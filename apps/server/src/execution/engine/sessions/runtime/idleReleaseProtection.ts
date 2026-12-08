import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PortDiscovery } from "../../../../workspace/preview/session/PortScanner.ts";

/** Only applicable to automatic retention; explicit Stop and detach remain unguarded. */
export const captureAgentListener = Effect.gen(function* () {
  const scanner = yield* Effect.serviceOption(PortDiscovery);
  return (threads: ReadonlySet<ThreadId>) =>
    threads.size > 0 && Option.isSome(scanner)
      ? scanner.value
          .hasAgentServerForThreads(threads)
          .pipe(Effect.catchCause(() => Effect.succeed(false)))
      : Effect.succeed(false);
});

/** Report no pending work when the provider has no probe. Preserve the caller's failure policy. */
export const probeProviderWork = (probe: Effect.Effect<boolean> | undefined, onFailure: boolean) =>
  probe === undefined
    ? Effect.succeed(false)
    : probe.pipe(Effect.catchCause(() => Effect.succeed(onFailure)));
