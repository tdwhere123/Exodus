import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../../transport/rpc/runtime.ts";

export function createGoogleProfileCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    getGoogleProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:account:get-google-profile",
      tag: WS_METHODS.accountGetGoogleProfile,
    }),
    startGoogleSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:account:start-google-sign-in",
      tag: WS_METHODS.accountStartGoogleSignIn,
    }),
    signOutGoogle: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:account:sign-out-google",
      tag: WS_METHODS.accountSignOutGoogle,
    }),
  };
}
