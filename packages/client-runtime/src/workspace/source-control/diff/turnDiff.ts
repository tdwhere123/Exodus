import type { EnvironmentRegistry } from "../../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "../../../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { EXECUTION_WS_METHODS } from "@exodus/contracts/execution";
export function createTurnDiffQuery<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:execution:turn-diff",
    tag: EXECUTION_WS_METHODS.getTurnDiff,
  });
}
