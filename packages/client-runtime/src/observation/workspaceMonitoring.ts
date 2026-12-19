import type { EnvironmentRegistry } from "../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { EXODUS_OBSERVATION_QUERY_METHODS, WS_METHODS } from "@exodus/contracts/protocol/rpc";
export function createWorkspaceMonitoringCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const listFolders = createEnvironmentRpcCommand(runtime, {
    label: "local-workspace-monitoring:folders",
    tag: WS_METHODS.workspaceListFolders,
  });
  const preview = createEnvironmentRpcCommand(runtime, {
    label: "local-workspace-monitoring:preview",
    tag: EXODUS_OBSERVATION_QUERY_METHODS.workspaceFilePreview,
  });
  const watchStatus = createEnvironmentRpcCommand(runtime, {
    label: "local-workspace-monitoring:status",
    tag: EXODUS_OBSERVATION_QUERY_METHODS.workspaceFileStatus,
  });
  return { listFolders, preview, watchStatus };
}
