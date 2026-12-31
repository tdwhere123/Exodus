import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

/** An anchor-selected batch on the verified current Host. */
export function createWorkBatchQuery<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:work-batch",
    tag: EXODUS_WS_METHODS.readWorkBatch,
  });
}
