import { createObservationCatalogQueries } from "@exodus/client-runtime/observation";
import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand, type AtomCommand } from "@exodus/client-runtime/transport/rpc";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type {
  ExternalAccountPublic,
  ObservationSourceCatalogEntry,
} from "@exodus/contracts/observation";
import { useContext, useEffect, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { usePrimaryEnvironmentId } from "~/environments/environments";

const {
  documentExtensionsCommand,
  extensionRequestQuery,
  pendingExtensionRequestsQuery,
  readObservationHistory,
  listExternalAccounts,
  listGmailLabels,
  createExternalAccount,
  revokeExternalAccount,
  beginExternalAccountAuthorization,
  completeExternalAccountAuthorization,
  testExternalAccountConnection,
  documentNavigationQuery,
  readObservationSourceCatalog,
  queryForgeSource,
  queryNewsSource,
  publicFeedGrant,
  documentRevision,
} = createObservationCatalogQueries(connectionAtomRuntime);
export {
  documentExtensionsCommand,
  extensionRequestQuery,
  pendingExtensionRequestsQuery,
  readObservationHistory,
  listExternalAccounts,
  createExternalAccount,
  revokeExternalAccount,
  beginExternalAccountAuthorization,
  completeExternalAccountAuthorization,
  testExternalAccountConnection,
  documentNavigationQuery,
};
export type ObservationCatalogStatus = "idle" | "loading" | "ready" | "error" | "unavailable";

function useSourceQuery<Input, Output, Error, const Fallback extends Output | null>(
  command: AtomCommand<
    { readonly environmentId: EnvironmentId; readonly input: Input },
    Output,
    Error
  >,
  unavailable: Fallback,
) {
  const registry = useContext(RegistryContext);
  const environmentId = usePrimaryEnvironmentId();
  return async (input: Input, signal?: AbortSignal): Promise<Output | Fallback> => {
    if (!environmentId || !registry) return unavailable;
    const response = await runAtomCommand(
      registry,
      command,
      { environmentId, input },
      { signal, reportFailure: false, reportDefect: false },
    );
    return response._tag === "Success" ? response.value : unavailable;
  };
}

export function useForgeSourceQuery() {
  return useSourceQuery(queryForgeSource, { status: "unavailable" });
}

export function useGmailLabelQuery() {
  return useSourceQuery(listGmailLabels, null);
}

export function useNewsSourceQuery() {
  return useSourceQuery(queryNewsSource, { status: "unavailable", candidates: [] });
}

export function usePublicFeedGrant() {
  return useSourceQuery(publicFeedGrant, { status: "unavailable" });
}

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

export function useInvalidateDocumentCatalog(environmentId: EnvironmentId) {
  const registry = useContext(RegistryContext);
  return () => registry.update(documentRevision(environmentId), (value) => value + 1);
}
export { ExtensionInstallImpact } from "./ExtensionInstallImpact";
