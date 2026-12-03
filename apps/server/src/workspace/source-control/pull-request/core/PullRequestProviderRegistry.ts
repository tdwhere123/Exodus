import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { SourceControlProviderKind } from "@exodus/contracts/workspace";

import * as BuiltInDrivers from "../../forge/SourceControlDrivers.ts";
import { sourceControlDefinitions } from "../../forge/sourceControlDefinitions.ts";
import type { PullRequestProviderApi } from "@exodus/source-control-core/server/PullRequestProvider";

export class PullRequestProviderRegistry extends Context.Service<
  PullRequestProviderRegistry,
  {
    readonly get: (
      kind: SourceControlProviderKind,
    ) => Effect.Effect<PullRequestProviderApi | null>;
    /** Already-loaded provider, or null when this host has not been used. */
    readonly peek: (kind: SourceControlProviderKind) => PullRequestProviderApi | null;
    readonly kinds: ReadonlyArray<SourceControlProviderKind>;
  }
>()("@exodus/server/workspace/source-control/pull-request/core/PullRequestProviderRegistry") {}

export function fromProviders(
  providers: ReadonlyArray<PullRequestProviderApi>,
): PullRequestProviderRegistry["Service"] {
  const byKind = new Map(providers.map((provider) => [provider.kind, provider]));
  return {
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    peek: (kind) => byKind.get(kind) ?? null,
    kinds: providers.map((provider) => provider.kind),
  };
}

/** @public */
export const make = Effect.gen(function* () {
  const drivers = yield* BuiltInDrivers.SourceControlDrivers;
  return {
    kinds: sourceControlDefinitions.definitions.map((definition) => definition.kind),
    peek: (kind: SourceControlProviderKind) => drivers.peek(kind)?.instance.pullRequests ?? null,
    get: (kind: SourceControlProviderKind) =>
      drivers.get(kind).pipe(Effect.map((entry) => entry?.instance.pullRequests ?? null)),
  };
});

export const layer = Layer.effect(PullRequestProviderRegistry, make);
