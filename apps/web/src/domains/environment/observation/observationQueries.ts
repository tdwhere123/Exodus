import { RegistryContext } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import type { ObservationSourceCatalogEntry } from "@exodus/contracts/observation";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
} from "@exodus/contracts/protocol/rpc";
import { useContext, useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/state/environments";

export const readObservationSourceCatalog = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "observation-source-catalog",
  tag: EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog,
});

export const readObservationHistory = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "observation-history",
  tag: EXODUS_OBSERVATION_QUERY_METHODS.history,
});

export const listExternalAccounts = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "external-account-list",
  tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.list,
});

export const createExternalAccount = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "external-account-create",
  tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.create,
});

export const revokeExternalAccount = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "external-account-revoke",
  tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke,
});

export const beginExternalAccountAuthorization = createEnvironmentRpcCommand(
  connectionAtomRuntime,
  {
    label: "external-account-begin-authorization",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization,
  },
);

export const completeExternalAccountAuthorization = createEnvironmentRpcCommand(
  connectionAtomRuntime,
  {
    label: "external-account-complete-authorization",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization,
  },
);

export const testExternalAccountConnection = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "external-account-test-connection",
  tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection,
});

export type ObservationCatalogStatus = "idle" | "loading" | "ready" | "error" | "unavailable";

export function useObservationSourceCatalog(enabled: boolean): {
  readonly status: ObservationCatalogStatus;
  readonly sources: readonly ObservationSourceCatalogEntry[] | null;
} {
  const registry = useContext(RegistryContext);
  const environmentId = usePrimaryEnvironmentId();
  const [loaded, setLoaded] = useState<{
    readonly environmentId: string;
    readonly status: "ready" | "error";
    readonly sources: readonly ObservationSourceCatalogEntry[] | null;
  } | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- replaces the source catalog read while this hook is mounted
  useEffect(() => {
    if (!enabled || environmentId === null || registry == null) return;
    let cancelled = false;
    const requested = environmentId;
    void runAtomCommand(
      registry,
      readObservationSourceCatalog,
      { environmentId: requested, input: {} },
      { label: "observation-source-catalog", reportFailure: false, reportDefect: false },
    ).then((result) => {
      if (cancelled) return;
      if (result._tag === "Failure") {
        setLoaded({ environmentId: requested, status: "error", sources: null });
        return;
      }
      setLoaded({ environmentId: requested, status: "ready", sources: result.value.sources });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, environmentId, registry]);

  if (!enabled) return { status: "idle", sources: null };
  if (environmentId === null || registry == null) return { status: "unavailable", sources: null };
  if (loaded === null || loaded.environmentId !== environmentId) {
    return { status: "loading", sources: null };
  }
  return { status: loaded.status, sources: loaded.sources };
}
