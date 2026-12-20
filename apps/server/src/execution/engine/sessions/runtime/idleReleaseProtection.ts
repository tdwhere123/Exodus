import type { ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { PortDiscovery } from "../../../../workspace/preview/session/PortScanner.ts";

/** Only applicable to automatic retention; explicit Stop and detach remain unguarded. */
export const captureAgentListener = Effect.gen(function* () {
  const scanner = yield* Effect.serviceOption(PortDiscovery);
  return (threadId: ThreadId) =>
    Option.isSome(scanner)
      ? scanner.value
          .hasAgentServerForThreads(new Set([threadId]))
          .pipe(Effect.catchCause(() => Effect.succeed(false)))
      : Effect.succeed(false);
});
