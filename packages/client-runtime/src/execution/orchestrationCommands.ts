import type { EnvironmentRegistry } from "../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { EXECUTION_WS_METHODS } from "@exodus/contracts/execution";
export function createOrchestrationDispatch<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "execution.dispatchCommand",
    tag: EXECUTION_WS_METHODS.dispatchCommand,
  });
}
