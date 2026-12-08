import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";

import { createEnvironmentRpcCommand } from "../transport/rpc/runtime.ts";
import type * as EnvironmentRegistry from "../host/connection/supervisor/registry.ts";

export function createFormatConversionCommands<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  return {
    convert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:content:convert",
      tag: WS_METHODS.contentConvert,
    }),
    probeConverters: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:content:probe-converters",
      tag: WS_METHODS.contentProbeConverters,
    }),
  };
}
