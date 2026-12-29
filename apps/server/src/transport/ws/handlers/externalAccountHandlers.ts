import { ExternalAccountRejected, ObservationSourceKind } from "@exodus/contracts/observation";
import {
  EXODUS_EXTERNAL_ACCOUNT_METHODS,
  EXODUS_OBSERVATION_SOURCE_QUERY_METHODS,
} from "@exodus/contracts/protocol/rpc";
import type { InternalFault } from "@exodus/contracts/protocol/command";
import { EnvironmentSourceRegistry } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ExternalAccountRegistry } from "../../../access/secrets/externalAccountRegistry.ts";
import { verifyHumanOperatePrincipal } from "../../../access/session/HumanPrincipal.ts";
import type { AuthenticatedSession } from "../../../protocol/auth/EnvironmentAuthTag.ts";
import { describeSourceConfigFields } from "../../../observation/awareness/sourceCatalogFields.ts";
import { builtinObservationSourceDefinitions } from "../../../observation/subscription/builtinSourceCatalog.ts";

const internalFault: InternalFault = { _tag: "internal_fault" };
const decodeSourceKind = Schema.decodeUnknownEffect(ObservationSourceKind);

const accountCall = <A>(effect: Effect.Effect<A, ExternalAccountRejected>) =>
  effect.pipe(
    Effect.mapError((error): InternalFault | ExternalAccountRejected =>
      error._tag === "external_account_rejected" ? error : internalFault,
    ),
  );

export const makeExternalAccountHandlers = Effect.fn("ws.handlers.externalAccount")(function* (
  session: Effect.Effect<AuthenticatedSession | undefined> = Effect.undefined,
) {
  const accounts = Option.getOrUndefined(yield* Effect.serviceOption(ExternalAccountRegistry));
  const sources = Option.getOrUndefined(yield* Effect.serviceOption(EnvironmentSourceRegistry));
  const missing = Effect.fail(internalFault);
  return {
    [EXODUS_OBSERVATION_SOURCE_QUERY_METHODS.catalog]: Effect.fn("ws.handlers.sourceCatalog")(
      function* () {
        const definitions = sources?.definitions ?? builtinObservationSourceDefinitions;
        return {
          sources: yield* Effect.forEach(definitions, (definition) =>
            Effect.gen(function* () {
              return {
                kind: yield* decodeSourceKind(definition.kind).pipe(
                  Effect.mapError(() => internalFault),
                ),
                trustTier: definition.trustTier,
                configVersion: definition.configVersion,
                supportedCoverageModes: [...definition.supportedCoverageModes],
                fields: describeSourceConfigFields(definition.configSchema),
              };
            }),
          ),
        };
      },
    ),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.list]: () =>
      accounts === undefined
        ? missing
        : accountCall(
            // Sample the waiter first. A callback committing mid-read can need one extra poll,
            // but a completed waiter can never be paired with a stale pending account.
            Effect.all(
              {
                gmailDesktop: accounts.gmailDesktop,
                calendarDesktop: accounts.calendarDesktop,
                accounts: accounts.list(),
              },
              { concurrency: 1 },
            ),
          ),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.listGmailLabels]: (
      input: Parameters<ExternalAccountRegistry["Service"]["listGmailLabels"]>[0],
    ) =>
      accounts === undefined
        ? missing
        : Effect.flatMap(session, (current) =>
            accountCall(accounts.listGmailLabels(input, verifyHumanOperatePrincipal(current))),
          ),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.get]: (input: { readonly accountId: string }) =>
      accounts === undefined
        ? missing
        : accountCall(accounts.get(input.accountId).pipe(Effect.map((account) => ({ account })))),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.create]: (
      input: Parameters<ExternalAccountRegistry["Service"]["create"]>[0],
    ) =>
      accounts === undefined
        ? missing
        : accountCall(accounts.create(input).pipe(Effect.map((account) => ({ account })))),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.revoke]: (input: { readonly accountId: string }) =>
      accounts === undefined
        ? missing
        : accountCall(
            accounts.revoke(input.accountId).pipe(Effect.map((account) => ({ account }))),
          ),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.beginAuthorization]: (
      input: Parameters<ExternalAccountRegistry["Service"]["beginAuthorization"]>[0],
    ) => (accounts === undefined ? missing : accountCall(accounts.beginAuthorization(input))),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.completeAuthorization]: (
      input: Parameters<ExternalAccountRegistry["Service"]["completeAuthorization"]>[0],
    ) =>
      accounts === undefined
        ? missing
        : accountCall(
            accounts.completeAuthorization(input).pipe(Effect.map((account) => ({ account }))),
          ),
    [EXODUS_EXTERNAL_ACCOUNT_METHODS.testConnection]: (input: { readonly accountId: string }) =>
      accounts === undefined ? missing : accountCall(accounts.testConnection(input.accountId)),
  };
});
