import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../../../transport/rpc/runtime.ts";
import type * as EnvironmentRegistry from "../../connection/supervisor/registry.ts";

export function createUserProfileCommands<R, E>(
  runtime: Atom.AtomRuntime<R | EnvironmentRegistry.EnvironmentRegistry, E>,
) {
  return {
    userProfile: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:account:profile",
      tag: WS_METHODS.accountGetProfile,
      staleTimeMs: 30_000,
    }),
    getUserProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:account:get-profile",
      tag: WS_METHODS.accountGetProfile,
    }),
    updateUserProfile: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:account:update-profile",
      tag: WS_METHODS.accountUpdateProfile,
      concurrency: {
        mode: "serial",
        key: ({ environmentId }) => environmentId,
      },
    }),
  };
}
