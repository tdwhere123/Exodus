import { imapCollectionDefinition } from "@exodus/connector-mail/definition";
import { ImapReadError, withImapReadSession } from "@exodus/connector-mail/imap";
import {
  decodeImapCursor,
  encodeImapCursor,
  imapMessageEntityKey,
  readImapBatch,
} from "@exodus/connector-mail/imap-sync";
import {
  ObservationInstant,
  normalizeImapFilter,
  normalizeImapTarget,
} from "@exodus/contracts/observation";
import { EntityVersion, NonNegativeInt, Revision } from "@exodus/contracts/protocol/identity";
import {
  defineObservationCollectorDriver,
  makeSubscriptionConfigDecoder,
  type ObservationCollectorError,
} from "@exodus/observation-core/collector";
import { SecretResolver } from "@exodus/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  guardImapEndpoint,
  loadImapCredential,
  readLiveImapCredentialGeneration,
} from "../../access/secrets/imapAccountCredential.ts";
import { requireSettingsSecret } from "../../access/secrets/settingsSecretValue.ts";
import { nodeOutboundLookup, OutboundDnsLookup } from "../../platform/http/outboundUrlGuard.ts";
import { ServerSecretStore } from "../../platform/secrets/ServerSecretStoreTag.ts";
import { ObservationProcessGeneration } from "../../observation/truth/observationStore.ts";

const isImapReadError = Schema.is(ImapReadError);
const definition = imapCollectionDefinition;
const sourceKind = definition.kind;
const decode = makeSubscriptionConfigDecoder(definition);
const denied = { _tag: "auth_failed", sourceKind } as const;
const unavailable = { _tag: "transient_unavailable", sourceKind } as const;

export class ImapObservationTransport extends Context.Reference<typeof withImapReadSession>(
  "@exodus/server/composition/ImapObservationTransport",
  { defaultValue: () => withImapReadSession },
) {}

export function imapObservationCollector(deps: {
  sql: SqlClient.SqlClient;
  transport: typeof withImapReadSession;
  secrets: ServerSecretStore["Service"] | undefined;
  resolver: SecretResolver["Service"] | undefined;
  lookup?: typeof nodeOutboundLookup;
}) {
  return defineObservationCollectorDriver({
    definition,
    collect: Effect.fn("ImapObservation.collect")(function* (scope, cursor, budget) {
      const config = yield* decode(scope);
      if (
        scope.hostScope.owner.kind !== "user_private" ||
        scope.audience.kind !== "user_private" ||
        scope.hostScope.projectId !== null ||
        scope.hostScope.exclusiveBotId !== null ||
        scope.normalizedTarget !== normalizeImapTarget(config) ||
        scope.normalizedFilter !== normalizeImapFilter(config) ||
        !deps.secrets ||
        !deps.resolver
      )
        return yield* Effect.fail(denied);
      if (cursor !== null && cursor.subscriptionId !== scope.subscriptionId)
        return yield* Effect.fail(unavailable);
      const previous = cursor?.cursorToken == null ? null : decodeImapCursor(cursor.cursorToken);
      if (previous === undefined) return yield* Effect.fail(unavailable);
      const readGeneration = readLiveImapCredentialGeneration(
        config.accountId,
        scope.hostScope.credentialScopeKey,
      ).pipe(
        Effect.provideService(SqlClient.SqlClient, deps.sql),
        Effect.mapError(() => denied),
      );
      const anchor = yield* readGeneration;
      const checkLive = readGeneration.pipe(
        Effect.flatMap((now) =>
          now.generation === anchor.generation && now.publication === anchor.publication
            ? Effect.void
            : Effect.fail(denied),
        ),
      );
      const credential = yield* loadImapCredential(
        config.accountId,
        anchor.publication,
        deps.secrets,
      ).pipe(Effect.mapError(() => denied));
      const endpoint = yield* guardImapEndpoint(
        credential.hostname,
        deps.lookup ?? nodeOutboundLookup,
      ).pipe(Effect.mapError(() => denied));
      yield* checkLive;
      const appPassword = yield* requireSettingsSecret(
        deps.resolver,
        credential.passwordReference,
      ).pipe(Effect.mapError(() => denied));
      const callback = Effect.runPromiseWith(yield* Effect.context());
      const process = scope.processGeneration ?? (yield* ObservationProcessGeneration);
      const continuity = `${process}:${scope.version}:${anchor.generation}`;
      const batch = yield* Effect.tryPromise({
        try: (signal) =>
          deps.transport(
            {
              endpoint,
              credentials: { user: credential.user, appPassword },
              mailbox: config.mailbox,
              signal,
              authorize: () => callback(checkLive, { signal }),
            },
            (reader) =>
              readImapBatch(reader, previous, budget.maxFacts, {
                continuity,
                cursorVersion: cursor?.version ?? 0,
              }),
          ),
        catch: (e): ObservationCollectorError =>
          isImapReadError(e) && e.kind === "auth_failed" ? denied : unavailable,
      });
      yield* checkLive;
      const now = ObservationInstant.make(DateTime.formatIso(yield* DateTime.now));
      const gap =
        batch.historyGap === null
          ? null
          : {
              reason:
                "IMAP mailbox UIDVALIDITY changed; earlier UID history cannot be reconstructed.",
              gapFromAt: null,
              gapThroughAt: now,
              detectedAt: now,
            };
      // UIDNEXT tells us arrival progress, not whether flags changed or an old message was removed.
      // Do not give a mailbox-completeness guarantee the server has not made.
      const coverage = {
        subscriptionId: scope.subscriptionId,
        coverageMode: "latest_snapshot" as const,
        coveredFromAt: null,
        coveredThroughAt: batch.mode === "snapshot" || batch.caughtUp ? now : null,
      };
      const version = (cursor?.version ?? 0) + 1;
      const entities = batch.messages.map((message) => ({
        entityKey: imapMessageEntityKey(batch.next.uidValidity, message.uid),
        observedAt: now,
        state: { status: "present", message },
      }));
      return {
        subscriptionId: scope.subscriptionId,
        sourceKind,
        ...(batch.window === undefined
          ? {}
          : {
              observedAfterCursorVersion: EntityVersion.make(batch.window.openedAfterVersion),
            }),
        ...(batch.window?.offline
          ? {
              offlineBatch: `imap:${batch.next.uidValidity}:v${batch.window.openedAfterVersion}`,
              offlineWindowState: batch.next.window ? ("open" as const) : ("closed" as const),
            }
          : batch.historyGap === "uidvalidity_changed" && previous?.window?.offline
            ? {
                offlineBatch: `imap:${previous.uidValidity}:v${previous.window.openedAfterVersion}`,
                offlineWindowState: "invalidated" as const,
              }
            : {}),
        facts:
          batch.mode === "snapshot"
            ? []
            : entities.map((e) => ({
                dedupeKey: e.entityKey,
                entityKey: e.entityKey,
                occurredAt: now,
                summary: "Observed an IMAP message arrival",
                payload: e.state,
                stateSnapshot: e.state,
              })),
        nextCursor: {
          ...coverage,
          cursorToken: encodeImapCursor(batch.next),
          version: EntityVersion.make(version),
          historyGap: gap ?? cursor?.historyGap ?? null,
          syncedAt: now,
        },
        coverageInterval: {
          ...coverage,
          cursorVersion: Revision.make(version),
          intervalOrdinal: NonNegativeInt.make(0),
          historyGap: gap,
          recordedAt: now,
        },
        ...(gap === null ? {} : { historyGap: gap }),
        ...(batch.mode === "snapshot"
          ? {
              baselineSnapshot: {
                baselineId: "imap:" + batch.next.uidValidity,
                capturedAt: now,
                replacesPriorBaseline: gap !== null,
                entities,
              },
            }
          : {}),
      };
    }),
  });
}

export const makeImapObservationCollector = Effect.fn("ImapObservation.make")(function* () {
  return imapObservationCollector({
    sql: yield* SqlClient.SqlClient,
    transport: yield* ImapObservationTransport,
    secrets: Option.getOrUndefined(yield* Effect.serviceOption(ServerSecretStore)),
    resolver: Option.getOrUndefined(yield* Effect.serviceOption(SecretResolver)),
    lookup:
      Option.getOrUndefined(yield* Effect.serviceOption(OutboundDnsLookup))?.resolve ??
      nodeOutboundLookup,
  });
});
