import { createOrchestrationDispatch } from "@exodus/client-runtime/execution";
import { useAtomValue } from "@effect/atom-react";
import {
  createAuthEnvironmentAtoms,
  createEnvironmentSessionAtoms,
  createPeerPairingCodeCommand,
} from "@exodus/client-runtime/access";
import {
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

const scopeAtoms = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.family((scope: AuthEnvironmentScope) =>
    Atom.make((get) => {
      if (environmentId === null) return false;
      const session = get(environmentSession.verifiedSessionAtom(environmentId));
      return (
        session !== null && session !== "unauthenticated" && sessionGrantsScope(session, scope)
      );
    }),
  ),
);

export function useEnvironmentScope(
  environmentId: EnvironmentId | null,
  scope: AuthEnvironmentScope,
): boolean {
  return useAtomValue(scopeAtoms(environmentId)(scope));
}

export function useEnvironmentCanConfigureRelay(environmentId: EnvironmentId | null): boolean {
  return useEnvironmentScope(environmentId, AuthRelayConfigureScope);
}

export function readEnvironmentCanConfigureRelay(environmentId: EnvironmentId): boolean {
  return readEnvironmentScope(environmentId, AuthRelayConfigureScope);
}

export function sessionHasScope(
  result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
  scope: AuthEnvironmentScope,
): boolean {
  const session = AsyncResult.getOrElse(result, () => null);
  return (
    result._tag !== "Failure" &&
    !result.waiting &&
    session !== null &&
    sessionGrantsScope(session, scope)
  );
}

export function readEnvironmentScope(
  environmentId: EnvironmentId,
  scope: AuthEnvironmentScope,
): boolean {
  return appAtomRegistry.get(scopeAtoms(environmentId)(scope));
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
export const dispatchOrchestrationCommand = createOrchestrationDispatch(connectionAtomRuntime);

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
