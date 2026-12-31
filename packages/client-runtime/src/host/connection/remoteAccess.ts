import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as Effect from "effect/Effect";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "./supervisor/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "../../transport/rpc/runtime.ts";

export function createRemoteAccessEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:remote-access:status",
    tag: WS_METHODS.remoteAccessGetStatus,
    staleTimeMs: 5_000,
  });
  const configure = createEnvironmentRpcCommand(runtime, {
    label: "environment-data:remote-access:configure",
    tag: WS_METHODS.remoteAccessConfigure,
    onSettled: ({ environmentId }, registry) =>
      Effect.sync(() => {
        registry.refresh(status({ environmentId, input: {} }));
      }),
  });
  return { status, configure };
}
