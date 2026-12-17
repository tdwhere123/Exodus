import { getExodusEnvironmentStreams } from "@exodus/client-runtime/protocol/projection";
import { createEnvironmentQueryAtomFamily } from "@exodus/client-runtime/transport/rpc";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RegistryContext } from "@effect/atom-react";
import { createEnvironmentRpcCommand, runAtomCommand } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  ExternalAccountPublic,
  ExtensionInstallRequest,
  ObservationSourceCatalogEntry,
} from "@exodus/contracts/observation";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
} from "@exodus/contracts/protocol/rpc";
import { useContext, useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/environments/environments";

export const documentExtensionsCommand =
  getExodusEnvironmentStreams(connectionAtomRuntime).documentExtensions;

// Replayed tool calls can point to the same request. Share one authorized snapshot per session.
type RequestLookup = Pick<ExtensionInstallRequest, "conversationId" | "runId" | "requestId"> & {
  readonly environmentId: EnvironmentId;
  readonly generation: number;
};
export const extensionRequestQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "extension-install-request",
  execute: ({ environmentId, conversationId, runId, requestId }: RequestLookup) =>
    Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
      documentExtensionsCommand.run(registry, {
        environmentId,
        input: { action: "requests", conversationId, runId, requestId },
      }),
    ),
  idleTtlMs: 0,
});

const readObservationSourceCatalog = createEnvironmentRpcCommand(connectionAtomRuntime, {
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

export function useObservationSourceCatalog(
  enabled: boolean,
  scopedEnvironmentId?: EnvironmentId | null,
): {
  readonly status: ObservationCatalogStatus;
  readonly sources: readonly ObservationSourceCatalogEntry[] | null;
} {
  const registry = useContext(RegistryContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId =
    scopedEnvironmentId === undefined ? primaryEnvironmentId : scopedEnvironmentId;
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

/** Read the public account catalogue in the same workspace as the subscription editor. */
export function useObservationExternalAccounts(enabled: boolean): {
  readonly status: ObservationCatalogStatus;
  readonly accounts: readonly ExternalAccountPublic[];
} {
  const registry = useContext(RegistryContext);
  const environmentId = usePrimaryEnvironmentId();
  const [loaded, setLoaded] = useState<{
    readonly environmentId: string;
    readonly status: "ready" | "error";
    readonly accounts: readonly ExternalAccountPublic[];
  } | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- host RPC refreshes the account list for the active editor
  useEffect(() => {
    if (!enabled || environmentId === null || registry == null) return;
    let cancelled = false;
    const requested = environmentId;
    void runAtomCommand(
      registry,
      listExternalAccounts,
      { environmentId: requested, input: {} },
      { label: "external-account-list", reportFailure: false, reportDefect: false },
    ).then((result) => {
      if (cancelled) return;
      setLoaded(
        result._tag === "Failure"
          ? { environmentId: requested, status: "error", accounts: [] }
          : { environmentId: requested, status: "ready", accounts: result.value.accounts },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, environmentId, registry]);

  if (!enabled) return { status: "idle", accounts: [] };
  if (environmentId === null || registry == null) return { status: "unavailable", accounts: [] };
  if (loaded?.environmentId !== environmentId) return { status: "loading", accounts: [] };
  return { status: loaded.status, accounts: loaded.accounts };
}

// Never persist extension metadata or cross a change of authenticated session.
const documentRevision = Atom.family((_id: EnvironmentId) => Atom.make(0));
export function useInvalidateDocumentCatalog(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  return () => registry.update(documentRevision(environmentId), (value) => value + 1);
}
export const documentNavigationQuery = createEnvironmentQueryAtomFamily(connectionAtomRuntime, {
  label: "document-navigation",
  execute: ({ environmentId }: { environmentId: EnvironmentId; generation: number }) =>
    Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
      documentExtensionsCommand.run(registry, { environmentId, input: { action: "list" } }),
    ),
  refreshTrigger: ({ environmentId }) => documentRevision(environmentId),
  idleTtlMs: 0,
  refreshIntervalMs: 30000,
});
