import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
export function createOrchestrationDispatch<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const dispatchOrchestrationCommand = createEnvironmentRpcCommand(runtime, {
    label: "orchestration.dispatchCommand",
    tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  });
  return dispatchOrchestrationCommand;
}
