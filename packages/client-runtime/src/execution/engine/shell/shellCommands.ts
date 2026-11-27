import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import { Atom } from "effect/reactivity";

import { createEnvironmentRpcCommand } from "../../../transport/rpc/runtime.ts";
import type { EnvironmentRegistry } from "../../../host/connection/supervisor/registry.ts";

export function createShellEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    openInEditor: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:shell:open-in-editor",
      tag: WS_METHODS.shellOpenInEditor,
    }),
  };
}
