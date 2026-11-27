import type { SecretReference } from "@exodus/contracts/access";
import type { SecretSourceCheckResult } from "@exodus/contracts/host";
import * as SecretResolver from "@exodus/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class SecretCheckProviderPort extends Context.Service<
  SecretCheckProviderPort,
  {
    readonly applySecretAndRefresh: (
      reference: SecretReference,
      value: string,
    ) => Effect.Effect<void>;
  }
>()("@exodus/server/access/secrets/SecretCheck/SecretCheckProviderPort") {}

export class SecretCheck extends Context.Service<
  SecretCheck,
  {
    /**
     * Reads one secret fresh for the Settings "check" button and never returns the value. A
     * readable secret also rebuilds the provider instances that read it, from that same read.
     */
    readonly check: (reference: SecretReference) => Effect.Effect<SecretSourceCheckResult>;
  }
>()("@exodus/server/access/secrets/SecretCheck") {}

const make = Effect.gen(function* () {
  const resolver = yield* SecretResolver.SecretResolver;
  const providerPort = yield* SecretCheckProviderPort;

  const check = Effect.fn("SecretCheck.check")(function* (reference: SecretReference) {
    const [value] = yield* resolver.read([reference], { fresh: true });
    if (value === undefined || value.trim() === "") {
      return {
        _tag: "Failed",
        detail: `Could not read this secret from "${yield* resolver.label(reference.provider)}". Check the provider's settings and that its store is unlocked.`,
      } as const;
    }
    yield* providerPort.applySecretAndRefresh(reference, value);
    return { _tag: "Resolved" } as const;
  });

  return SecretCheck.of({ check });
});

export const layer = Layer.effect(SecretCheck, make);
