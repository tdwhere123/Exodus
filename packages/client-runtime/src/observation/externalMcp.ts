import type { EnvironmentRegistry } from "../host/connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../transport/rpc/runtime.ts";
import type { Atom } from "effect/reactivity";
import { EXODUS_EXTERNAL_MCP_METHODS } from "@exodus/contracts/protocol/rpc";
export function createExternalMcpCommands<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const listServers = createEnvironmentRpcCommand(runtime, {
    label: "external-mcp-list",
    tag: EXODUS_EXTERNAL_MCP_METHODS.list,
  });
  const changeServer = createEnvironmentRpcCommand(runtime, {
    label: "external-mcp-change",
    tag: EXODUS_EXTERNAL_MCP_METHODS.change,
  });
  return { listServers, changeServer };
}
