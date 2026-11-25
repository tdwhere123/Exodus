import {
  type ProviderInstallCancelInput,
  type ProviderInstallState,
  ProviderSetupError,
  type ProviderSetupInput,
} from "@exodus/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

const unavailable = (
  input: { readonly instanceId: ProviderSetupInput["instanceId"] },
  operation: string,
) =>
  new ProviderSetupError({
    instanceId: input.instanceId,
    operation,
    detail: "Managed installation is not available for this provider instance.",
  });

export class ProviderInstallation extends Context.Service<
  ProviderInstallation,
  {
    readonly start: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly cancel: (
      input: ProviderInstallCancelInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
    readonly subscribe: (
      input: ProviderSetupInput,
    ) => Stream.Stream<ProviderInstallState, ProviderSetupError>;
    readonly remove: (
      input: ProviderSetupInput,
    ) => Effect.Effect<ProviderInstallState, ProviderSetupError>;
  }
>()("@exodus/server/provider/installation/providerInstallation") {}

const make = Effect.succeed(
  ProviderInstallation.of({
    start: Effect.fn("ProviderInstallation.start")(function* (input: ProviderSetupInput) {
      return yield* unavailable(input, "install");
    }),
    cancel: Effect.fn("ProviderInstallation.cancel")(function* (input: ProviderInstallCancelInput) {
      return yield* unavailable(input, "cancel-install");
    }),
    subscribe: (input) => Stream.fail(unavailable(input, "observe-install")),
    remove: Effect.fn("ProviderInstallation.remove")(function* (input: ProviderSetupInput) {
      return yield* unavailable(input, "remove-install");
    }),
  }),
);

export const layer = Layer.effect(ProviderInstallation, make);
