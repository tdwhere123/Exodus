import type { EnvironmentRegistry } from "../host/connection/supervisor/registry.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
} from "../transport/rpc/runtime.ts";
import { getExodusEnvironmentStreams } from "../protocol/projection/subscriptions.ts";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ExtensionInstallRequest } from "@exodus/contracts/observation";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_OBSERVATION_QUERY_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
  EXODUS_PUBLIC_FEED_GRANT_METHOD,
} from "@exodus/contracts/protocol/rpc";

export function createObservationCatalogQueries<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const documentExtensionsCommand = getExodusEnvironmentStreams(runtime).documentExtensions;
  const documentRevision = Atom.family((_id: EnvironmentId) => Atom.make(0));
  const pendingExtensionRequestsQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "pending-extension-requests",
    execute: ({ environmentId }: { environmentId: EnvironmentId; generation: number }) =>
      Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
        documentExtensionsCommand.run(registry, {
          environmentId,
          input: { action: "requests", pendingOnly: true },
        }),
      ),
    refreshTrigger: ({ environmentId }) => documentRevision(environmentId),
    idleTtlMs: 0,
    refreshIntervalMs: 30000,
  });

  // Replayed tool calls can point to the same request. Share one authorized snapshot per session.
  type RequestLookup = Pick<ExtensionInstallRequest, "conversationId" | "runId" | "requestId"> & {
    readonly environmentId: EnvironmentId;
    readonly generation: number;
  };
  const extensionRequestQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "extension-install-request",
    refreshTrigger: ({ environmentId }) => documentRevision(environmentId),
    refreshIntervalMs: 30000,
    execute: ({ environmentId, conversationId, runId, requestId }: RequestLookup) =>
      Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
        documentExtensionsCommand.run(registry, {
          environmentId,
          input: { action: "requests", conversationId, runId, requestId },
        }),
      ),
    isFinal: (value) =>
      value.kind === "requests" && value.items.length === 1 && value.items[0]?.status !== "pending",
    idleTtlMs: 0,
  });

  const queryForgeSource = createEnvironmentRpcCommand(runtime, {
    label: "observation-forge-source",
    tag: EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.forge,
  });

  const publicFeedGrant = createEnvironmentRpcCommand(runtime, {
    label: "public-feed-grant",
    tag: EXODUS_PUBLIC_FEED_GRANT_METHOD,
  });
  const queryNewsSource = createEnvironmentRpcCommand(runtime, {
    label: "observation-news-source",
    tag: EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.news,
  });

  const readObservationSourceCatalog = createEnvironmentRpcCommand(runtime, {
    label: "observation-source-catalog",
    tag: EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog,
  });

  const readObservationHistory = createEnvironmentRpcCommand(runtime, {
    label: "observation-history",
    tag: EXODUS_OBSERVATION_QUERY_METHODS.history,
  });

  const listExternalAccounts = createEnvironmentRpcCommand(runtime, {
    label: "external-account-list",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.list,
  });

  const listGmailLabels = createEnvironmentRpcCommand(runtime, {
    label: "gmail-labels",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels,
  });
  const createExternalAccount = createEnvironmentRpcCommand(runtime, {
    label: "external-account-create",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.create,
  });

  const revokeExternalAccount = createEnvironmentRpcCommand(runtime, {
    label: "external-account-revoke",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke,
  });

  const beginExternalAccountAuthorization = createEnvironmentRpcCommand(runtime, {
    label: "external-account-begin-authorization",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization,
  });

  const completeExternalAccountAuthorization = createEnvironmentRpcCommand(runtime, {
    label: "external-account-complete-authorization",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization,
  });

  const testExternalAccountConnection = createEnvironmentRpcCommand(runtime, {
    label: "external-account-test-connection",
    tag: EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection,
  });

  // Never persist extension metadata or cross a change of authenticated session.
  const documentNavigationQuery = createEnvironmentQueryAtomFamily(runtime, {
    label: "document-navigation",
    execute: ({ environmentId }: { environmentId: EnvironmentId; generation: number }) =>
      Effect.flatMap(AtomRegistry.AtomRegistry, (registry) =>
        documentExtensionsCommand.run(registry, { environmentId, input: { action: "list" } }),
      ),
    refreshTrigger: ({ environmentId }) => documentRevision(environmentId),
    idleTtlMs: 0,
    refreshIntervalMs: 30000,
  });

  return {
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
    queryNewsSource,
    publicFeedGrant,
    queryForgeSource,
    documentRevision,
  };
}
