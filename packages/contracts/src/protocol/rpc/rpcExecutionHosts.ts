import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import {
  BotHostGrant,
  BotHostGrantList,
  BotHostGrantListInput,
  BotHostGrantRevoke,
  BotHostGrantWrite,
  ExecutionHostList,
  ExecutionHostProfile,
  ExecutionHostRequestError,
  ExecutionHostResourceInput,
  SshDiscoveredHost,
  SshHostConnectInput,
  SshHostTargetInput,
} from "../../host/connection/executionHost.ts";
import { WS_METHODS } from "../command/rpcMethods.ts";

const hostError = Schema.Union([ExecutionHostRequestError, EnvironmentAuthorizationError]);

export const executionHostRpcs = [
  Rpc.make(WS_METHODS.sshHostsDiscover, {
    payload: Schema.Struct({}),
    success: Schema.Struct({ hosts: Schema.Array(SshDiscoveredHost) }),
    error: hostError,
  }),
  Rpc.make(WS_METHODS.sshHostsTest, {
    payload: SshHostTargetInput,
    success: Schema.Struct({ ok: Schema.Boolean }),
    error: hostError,
  }),
  Rpc.make(WS_METHODS.sshHostsConnect, {
    payload: SshHostConnectInput,
    success: ExecutionHostProfile,
    error: hostError,
  }),
  Rpc.make(WS_METHODS.sshHostsDisconnect, {
    payload: SshHostTargetInput,
    success: Schema.Struct({ removed: Schema.Boolean }),
    error: hostError,
  }),
  Rpc.make(WS_METHODS.executionHostsList, {
    payload: Schema.Struct({}),
    success: ExecutionHostList,
    error: hostError,
  }),
  Rpc.make(WS_METHODS.executionHostsResources, {
    payload: ExecutionHostResourceInput,
    success: ExecutionHostProfile,
    error: hostError,
  }),
  Rpc.make(WS_METHODS.botHostGrantsList, {
    payload: BotHostGrantListInput,
    success: BotHostGrantList,
    error: hostError,
  }),
  Rpc.make(WS_METHODS.botHostGrantsGrant, {
    payload: BotHostGrantWrite,
    success: BotHostGrant,
    error: hostError,
  }),
  Rpc.make(WS_METHODS.botHostGrantsRevoke, {
    payload: BotHostGrantRevoke,
    success: BotHostGrant,
    error: hostError,
  }),
];
