import {
  createEnvironmentRpcCommand,
  type AtomCommand,
  type AtomCommandOptions,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { m } from "../i18n/messages";

import { connectionAtomRuntime } from "~/connection/runtime";
import { readEnvironmentScope } from "./session";
import { useAtomCommand } from "./use-atom-command";

/** One orchestration dispatch command for attention, the composer queue, and timeline requests. */
export const dispatchOrchestrationCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "orchestration.dispatchCommand",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

const ORCHESTRATION_OPERATE_DENIED_MESSAGE = msg(
  "This connection cannot change threads or projects.",
);

export function useOrchestrationCommand<W extends { readonly environmentId: EnvironmentId }, A, E>(
  command: AtomCommand<W, A, E>,
  options?: string | AtomCommandOptions,
): (value: W) => Promise<AtomCommandResult<A, E | EnvironmentAuthorizationError>> {
  const run = useAtomCommand(command, options);
  return async (value: W): Promise<AtomCommandResult<A, E | EnvironmentAuthorizationError>> => {
    if (!readEnvironmentScope(value.environmentId, AuthOrchestrationOperateScope)) {
      return AsyncResult.failure(
        Cause.fail(
          new EnvironmentAuthorizationError({
            requiredScope: AuthOrchestrationOperateScope,
            message: m(ORCHESTRATION_OPERATE_DENIED_MESSAGE),
          }),
        ),
      );
    }
    return run(value);
  };
}
