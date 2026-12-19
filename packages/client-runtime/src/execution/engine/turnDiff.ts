import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "../../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
export function createTurnDiffQuery<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const turnDiffQueryAtom = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:execution:turn-diff",
    tag: ORCHESTRATION_V2_WS_METHODS.getTurnDiff,
  });
  return turnDiffQueryAtom;
}
