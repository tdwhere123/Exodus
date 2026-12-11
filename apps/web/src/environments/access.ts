import { useAtomValue } from "@effect/atom-react";
import {
  createAuthEnvironmentAtoms,
  createEnvironmentSessionAtoms,
  createPeerPairingCodeCommand,
} from "@exodus/client-runtime/access";
import {
  createEnvironmentRpcCommand,
  type AtomCommand,
  type AtomCommandOptions,
  type AtomCommandResult,
} from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationOperateScope,
  AuthRelayConfigureScope,
  EnvironmentAuthorizationError,
  sessionGrantsScope,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@exodus/contracts/access";
import { ORCHESTRATION_V2_WS_METHODS } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { m } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { appAtomRegistry } from "~/rpc/atomRegistry";

export const environmentIdsKey = (environmentIds: ReadonlyArray<EnvironmentId>) =>
  environmentIds.join("\n");

/** Key by environment ids so equal input lists reuse the atom and snapshot. */
export function environmentAtomList<A>(
  label: string,
  atom: (environmentId: EnvironmentId) => Atom.Atom<A>,
) {
  return Atom.family((key: string) =>
    Atom.make((get) =>
      key === "" ? [] : (key.split("\n") as EnvironmentId[]).map((id) => get(atom(id))),
    ).pipe(Atom.withLabel(`${label}:${key}`)),
  );
}

export const authEnvironment = createAuthEnvironmentAtoms(connectionAtomRuntime);
export const mintPeerPairingCode = createPeerPairingCodeCommand(connectionAtomRuntime);

export const environmentSession = createEnvironmentSessionAtoms(connectionAtomRuntime);
export const environmentSessionStatesAtom = environmentAtomList(
  "web-environment-session-states",
  environmentSession.sessionStateAtom,
);

const EMPTY_SESSION_STATE_ATOM = Atom.make(AsyncResult.initial<AuthSessionState>());

export function useEnvironmentScope(
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
): boolean {
  // Select the grant: every revalidation emits a new result, and most consumers are list rows.
  return useAtomValue(
    environmentId === null
      ? EMPTY_SESSION_STATE_ATOM
      : environmentSession.sessionStateAtom(environmentId),
    (result) => sessionHasScope(result, scope),
  );
}

export function useEnvironmentCanConfigureRelay(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? EMPTY_SESSION_STATE_ATOM
      : environmentSession.sessionStateAtom(environmentId),
    (result) => sessionHasScope(result, AuthRelayConfigureScope),
  );
}

export function readEnvironmentCanConfigureRelay(environmentId: EnvironmentId): boolean {
  const result = appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId));
  return sessionHasScope(result, AuthRelayConfigureScope);
}

export function sessionHasScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  const session = AsyncResult.getOrElse(result, () => null);
  return result._tag !== "Failure" && session !== null && sessionGrantsScope(session, scope);
}

export function readEnvironmentScope(
  environmentId: EnvironmentId,
  scope: AuthEnvironmentScope,
): boolean {
  return sessionHasScope(
    appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId)),
    scope,
  );
}

const EMPTY_PREPARED_CONNECTION_ATOM = Atom.make(Option.none()).pipe(
  Atom.withLabel("web-prepared-connection:empty"),
);

export function usePreparedConnection(environmentId: EnvironmentId | null) {
  return useAtomValue(
    environmentId === null
      ? EMPTY_PREPARED_CONNECTION_ATOM
      : environmentSession.preparedConnectionValueAtom(environmentId),
  );
}

export function readPreparedConnection(environmentId: EnvironmentId) {
  return Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
}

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
