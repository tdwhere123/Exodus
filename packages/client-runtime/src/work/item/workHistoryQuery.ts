import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

/** One authorized historical metadata page; no global history cache or prefetch. */
export function createWorkHistoryQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:work-history",
    tag: EXODUS_WS_METHODS.readWorkHistory,
  });
}
