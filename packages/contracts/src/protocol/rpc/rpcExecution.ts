import * as Rpc from "effect/rpc/Rpc";
import * as Schema from "effect/Schema";

import { EnvironmentAuthorizationError } from "../../access/session/auth.ts";
import {
  EXECUTION_WS_METHODS,
  ExecutionCommand,
  ExecutionSubscribeShellInput,
  ExecutionSubscribeThreadInput,
  ExecutionSubscribeCommandOutputInput,
  ExecutionCommandOutputFrame,
  ExecutionGetThreadFamilyInput,
  ExecutionGetOlderSettledThreadsInput,
  ExecutionGetTurnItemInput,
  ExecutionGetTurnItemResult,
  ExecutionThreadLaunchInput,
  ExecutionCommandOutputError,
  ExecutionGetShellSnapshotError,
  ExecutionGetThreadProjectionError,
  ExecutionThreadLaunchError,
} from "../../execution/commands/executionRpc.ts";
import {
  ExecutionArchivedShellSnapshot,
  ExecutionOlderSettledThreadsPage,
  ExecutionShellStreamItem,
  ExecutionThreadFamily,
  ExecutionThreadLaunchResult,
  ExecutionThreadStreamItem,
} from "../../execution/projection/threadProjection.ts";
import {
  ExecutionDispatchCommandError,
  ExecutionDispatchCommandResult,
} from "../../execution/commands/runCommands.ts";
import {
  OrchestrationGetTurnDiffError,
  OrchestrationGetTurnDiffInput,
  OrchestrationGetTurnDiffResult,
} from "../../workspace/source-control/git/checkpointDiff.ts";

const WsExecutionDispatchCommandRpc = Rpc.make(EXECUTION_WS_METHODS.dispatchCommand, {
  payload: ExecutionCommand,
  success: ExecutionDispatchCommandResult,
  error: Schema.Union([ExecutionDispatchCommandError, EnvironmentAuthorizationError]),
});

const WsExecutionGetTurnDiffRpc = Rpc.make(EXECUTION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationGetTurnDiffInput,
  success: OrchestrationGetTurnDiffResult,
  error: Schema.Union([OrchestrationGetTurnDiffError, EnvironmentAuthorizationError]),
});

const WsExecutionGetArchivedShellSnapshotRpc = Rpc.make(
  EXECUTION_WS_METHODS.getArchivedShellSnapshot,
  {
    payload: Schema.Struct({}),
    success: ExecutionArchivedShellSnapshot,
    error: Schema.Union([ExecutionGetShellSnapshotError, EnvironmentAuthorizationError]),
  },
);

const WsExecutionGetThreadFamilyRpc = Rpc.make(EXECUTION_WS_METHODS.getThreadFamily, {
  payload: ExecutionGetThreadFamilyInput,
  success: ExecutionThreadFamily,
  error: Schema.Union([ExecutionGetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsExecutionGetOlderSettledThreadsRpc = Rpc.make(EXECUTION_WS_METHODS.getOlderSettledThreads, {
  payload: ExecutionGetOlderSettledThreadsInput,
  success: ExecutionOlderSettledThreadsPage,
  error: Schema.Union([ExecutionGetShellSnapshotError, EnvironmentAuthorizationError]),
});

const WsExecutionGetTurnItemRpc = Rpc.make(EXECUTION_WS_METHODS.getTurnItem, {
  payload: ExecutionGetTurnItemInput,
  success: ExecutionGetTurnItemResult,
  error: Schema.Union([ExecutionGetThreadProjectionError, EnvironmentAuthorizationError]),
});

const WsExecutionLaunchThreadRpc = Rpc.make(EXECUTION_WS_METHODS.launchThread, {
  payload: ExecutionThreadLaunchInput,
  success: ExecutionThreadLaunchResult,
  error: Schema.Union([ExecutionThreadLaunchError, EnvironmentAuthorizationError]),
});

const WsExecutionSubscribeShellRpc = Rpc.make(EXECUTION_WS_METHODS.subscribeShell, {
  payload: ExecutionSubscribeShellInput,
  success: ExecutionShellStreamItem,
  error: Schema.Union([ExecutionGetShellSnapshotError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsExecutionSubscribeThreadRpc = Rpc.make(EXECUTION_WS_METHODS.subscribeThread, {
  payload: ExecutionSubscribeThreadInput,
  success: ExecutionThreadStreamItem,
  error: Schema.Union([ExecutionGetThreadProjectionError, EnvironmentAuthorizationError]),
  stream: true,
});

const WsExecutionSubscribeCommandOutputRpc = Rpc.make(EXECUTION_WS_METHODS.subscribeCommandOutput, {
  payload: ExecutionSubscribeCommandOutputInput,
  success: ExecutionCommandOutputFrame,
  error: Schema.Union([ExecutionCommandOutputError, EnvironmentAuthorizationError]),
  stream: true,
});

export const executionRpcs = [
  WsExecutionDispatchCommandRpc,
  WsExecutionGetTurnItemRpc,
  WsExecutionGetTurnDiffRpc,
  WsExecutionGetArchivedShellSnapshotRpc,
  WsExecutionGetThreadFamilyRpc,
  WsExecutionGetOlderSettledThreadsRpc,
  WsExecutionLaunchThreadRpc,
  WsExecutionSubscribeShellRpc,
  WsExecutionSubscribeThreadRpc,
  WsExecutionSubscribeCommandOutputRpc,
] as const;
