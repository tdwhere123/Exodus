import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcQueryAtomFamily } from "../../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
export function createTraceDetailQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const toolDetail = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "conversation-trace:turn-item",
    tag: ORCHESTRATION_V2_WS_METHODS.getTurnItem,
    staleTimeMs: 60_000,
    idleTtlMs: 60_000,
  });
  return toolDetail;
}
