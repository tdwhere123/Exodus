import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  VcsUnsupportedOperationError,
  type VcsDriverKind,
  type VcsError,
  type VcsInitInput,
} from "@exodus/contracts/workspace";
import * as VcsDriverRegistry from "../driver/VcsDriverRegistry.ts";

export class VcsProvisioningService extends Context.Service<
  VcsProvisioningService,
  {
    readonly initRepository: (input: VcsInitInput) => Effect.Effect<void, VcsError>;
  }
>()("@exodus/server/workspace/source-control/git/worktrees/VcsProvisioningService") {}

function assertSupportedKind(
  kind: VcsDriverKind | undefined,
): Effect.Effect<"git", VcsUnsupportedOperationError> {
  if (kind === undefined || kind === "git") {
    return Effect.succeed("git");
  }
  return Effect.fail(
    new VcsUnsupportedOperationError({
      operation: "VcsProvisioningService.resolveRequestedKind",
      kind,
      detail: "Git is the only supported VCS driver for repository provisioning.",
    }),
  );
}

/** @public */
export const make = Effect.gen(function* () {
  const registry = yield* VcsDriverRegistry.VcsDriverRegistry;

  const initRepository: VcsProvisioningService["Service"]["initRepository"] = Effect.fn(
    "VcsProvisioningService.initRepository",
  )(function* (input) {
    const kind = yield* assertSupportedKind(input.kind);
    const driver = yield* registry.get(kind);
    return yield* driver.initRepository(input);
  });

  return VcsProvisioningService.of({
    initRepository,
  });
});

export const layer = Layer.effect(VcsProvisioningService, make);
