import {
  createDeviceEnvironmentAtoms,
  resolveDeviceHubAccess,
} from "@exodus/client-runtime/workspace/device";
import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react";
import { useRef, useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironment } from "~/environments/environments";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/rpc/environmentQuery";
import { environmentSession, useEnvironmentScope } from "~/environments/access";

export const deviceEnvironment = createDeviceEnvironmentAtoms(connectionAtomRuntime);

export function useDeviceState(environmentId: EnvironmentId) {
  const resolve = useMessages();
  const connected = useEnvironment(environmentId)?.connection.phase === "connected";
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    connected && canRead ? deviceEnvironment.state({ environmentId, input: {} }) : null,
    resolve,
  );
  return { ...query, connected, canRead, state: query.isSuccess ? query.data : null };
}

export const deviceStreamAccess = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((hubBasePath: string) =>
    connectionAtomRuntime
      .atom((get) => {
        const prepared = Option.getOrNull(
          get(environmentSession.preparedConnectionValueAtom(environmentId)),
        );
        return prepared ? resolveDeviceHubAccess({ prepared, hubBasePath }) : Effect.never;
      })
      .pipe(Atom.setIdleTTL(0)),
  ),
);

export function useDeviceOperation() {
  const resolve = useMessages();
  const running = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run<A, E>(
    operation: () => Promise<AsyncResult.AsyncResult<A, E> | null>,
    onSuccess?: (value: A) => void,
  ) {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setError(null);
    return withUiCleanup(
      async () => {
        try {
          const result = await operation();
          if (result?._tag === "Failure")
            setError(formatEnvironmentQueryError(result.cause, resolve));
          if (result?._tag === "Success") onSuccess?.(result.value);
        } catch (cause) {
          setError(formatEnvironmentQueryError(Cause.fail(cause), resolve));
        }
      },
      () => {
        running.current = false;
        setPending(false);
      },
    );
  }
  return { pending, error, run };
}
