import type { EnvironmentRegistry } from "../../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { EXODUS_OBSERVATION_QUERY_METHODS, WS_METHODS } from "@exodus/contracts/protocol/rpc";
export function createFileEditorCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const readCurrentFile = createEnvironmentRpcCommand(runtime, {
    label: "project-file-editor:read-current-file",
    tag: WS_METHODS.projectsReadFile,
  });

  const currentFile = createEnvironmentRpcCommand(runtime, {
    label: "project-file-editor:disk-state",
    tag: EXODUS_OBSERVATION_QUERY_METHODS.currentFile,
  });
  return { readCurrentFile, currentFile };
}
