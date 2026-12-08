import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";

import { createEnvironmentRpcCommand } from "../../transport/rpc/runtime.ts";
import type * as EnvironmentRegistry from "../connection/supervisor/registry.ts";

export function createExecutionHostCommands<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  return {
    discoverSshHosts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:ssh-hosts:discover",
      tag: WS_METHODS.sshHostsDiscover,
    }),
    testSshHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:ssh-hosts:test",
      tag: WS_METHODS.sshHostsTest,
    }),
    connectSshHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:ssh-hosts:connect",
      tag: WS_METHODS.sshHostsConnect,
    }),
    disconnectSshHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:ssh-hosts:disconnect",
      tag: WS_METHODS.sshHostsDisconnect,
    }),
    listExecutionHosts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:execution-hosts:list",
      tag: WS_METHODS.executionHostsList,
    }),
    readExecutionHostResources: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:execution-hosts:resources",
      tag: WS_METHODS.executionHostsResources,
    }),
    listBotHostGrants: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bot-host-grants:list",
      tag: WS_METHODS.botHostGrantsList,
    }),
    grantBotHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bot-host-grants:grant",
      tag: WS_METHODS.botHostGrantsGrant,
    }),
    revokeBotHost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:server:bot-host-grants:revoke",
      tag: WS_METHODS.botHostGrantsRevoke,
    }),
  };
}
