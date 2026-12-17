import { WS_METHODS } from "@exodus/contracts/protocol/rpc";
import type { Atom } from "effect/reactivity";

import type * as EnvironmentRegistry from "./connection/supervisor/registry.ts";
import { createEnvironmentRpcCommand } from "../transport/rpc/runtime.ts";

export function createBackupCommands<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
) {
  return {
    createBackup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:host:backup:create",
      tag: WS_METHODS.backupCreate,
    }),
    manageBackup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:host:backup:manage",
      tag: WS_METHODS.backupManage,
    }),
    verifyBackup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:host:backup:verify",
      tag: WS_METHODS.backupVerify,
    }),
    restoreBackup: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:host:backup:restore",
      tag: WS_METHODS.backupRestore,
    }),
  };
}
