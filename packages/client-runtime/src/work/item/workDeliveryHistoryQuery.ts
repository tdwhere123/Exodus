import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";

/** Exact bounded Work activity receipts, independent of observation or live notification state. */
export function createWorkDeliveryHistoryQuery<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:work-delivery-history",
    tag: EXODUS_WS_METHODS.readWorkDeliveryHistory,
  });
}
