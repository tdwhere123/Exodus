import { PeerLinkError } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type { SqlClient } from "effect/sql/SqlClient";
import type { ServerSecretStore } from "../../../platform/secrets/ServerSecretStoreTag.ts";

export interface PeerLinkRow {
  readonly environment_id: string;
  readonly secret_name: string;
  readonly label: string;
  readonly urls_json: string;
  readonly access: string;
  readonly linked_at: string;
  readonly expires_at: string;
  readonly last_reached_at: string | null;
  readonly last_error: string | null;
  readonly fenced: number;
}

/**
 * Cleanup phase lives on the link row, so disabling the connection and keeping
 * the record commit together. Ordinary reads ignore these values.
 */
export const CLEANUP_PENDING = "peer-link-cleanup:pending";
export const CLEANUP_CONFIRMED = "peer-link-cleanup:confirmed";

export const cleanupPhase = (lastError: string | null): "pending" | "confirmed" | null =>
  lastError === CLEANUP_PENDING ? "pending" : lastError === CLEANUP_CONFIRMED ? "confirmed" : null;

/** Fails with a fixed storage error that keeps its cause; the log gets the details. */
export const failStorage = (cause: unknown) =>
  Effect.logWarning("Peer link storage failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new PeerLinkError({
          reason: "storage",
          message:
            "Linked environments could not be read or saved here. The server log has details.",
          cause,
        }),
      ),
    ),
  );

const readPeerCleanupRow = (sql: SqlClient, environmentId: EnvironmentId) =>
  sql<PeerLinkRow>`
    SELECT * FROM peer_environment_links WHERE environment_id = ${environmentId}
  `.pipe(
    Effect.catch(failStorage),
    Effect.map((rows) => rows[0]),
  );

const olderPairing = () =>
  new PeerLinkError({
    reason: "storage",
    message:
      "This disconnect is for an older pairing. It stopped without changing the current connection.",
  });

/** Cleanup changes only the original pairing. The caller owns identity checks before remote revoke. */
export const makePeerLinkCleanup = ({
  sql,
  secrets,
  revokeAtPeer,
}: {
  readonly sql: SqlClient;
  readonly secrets: Pick<ServerSecretStore["Service"], "get" | "remove">;
  readonly revokeAtPeer: (
    environmentId: EnvironmentId,
    urlsJson: string,
    token: string,
  ) => Effect.Effect<boolean>;
}) => {
  const readCleanupRow = readPeerCleanupRow.bind(undefined, sql);

  /** Deletes this pairing's credential and cleanup row. A newer secret_name is left alone. */
  const finishConfirmed = Effect.fn("PeerLinks.finishConfirmed")(function* (
    environmentId: EnvironmentId,
    secretName: string,
  ) {
    yield* secrets.remove(secretName).pipe(Effect.catch(failStorage));
    const removed = yield* sql<{ readonly environment_id: string }>`
      DELETE FROM peer_environment_links
      WHERE environment_id = ${environmentId}
        AND secret_name = ${secretName}
        AND last_error = ${CLEANUP_CONFIRMED}
      RETURNING environment_id
    `.pipe(Effect.catch(failStorage));
    if (removed.length === 0) {
      const current = yield* readCleanupRow(environmentId);
      if (current !== undefined && current.secret_name !== secretName) return yield* olderPairing();
      return yield* new PeerLinkError({
        reason: "storage",
        message: "The link cleanup record could not be removed. Disconnect again to finish.",
      });
    }
    return { removed: true as const, endedThere: true as const };
  });

  const continueCleanup = Effect.fn("PeerLinks.continueCleanup")(function* (
    environmentId: EnvironmentId,
    row: PeerLinkRow,
  ) {
    if (cleanupPhase(row.last_error) === "confirmed") {
      return yield* finishConfirmed(environmentId, row.secret_name);
    }
    const token = yield* secrets.get(row.secret_name).pipe(Effect.catch(failStorage));
    // A missing credential is not evidence the peer still holds the session, or that it ended.
    if (Option.isNone(token)) {
      return yield* new PeerLinkError({
        reason: "storage",
        message:
          "The link's credential is missing, so this machine cannot tell whether the peer ended the session.",
      });
    }
    const endedThere = yield* revokeAtPeer(
      environmentId,
      row.urls_json,
      new TextDecoder().decode(token.value),
    );
    if (!endedThere) return { removed: true as const, endedThere: false as const };
    const marked = yield* sql<{ readonly environment_id: string }>`
      UPDATE peer_environment_links
      SET last_error = ${CLEANUP_CONFIRMED}
      WHERE environment_id = ${environmentId}
        AND secret_name = ${row.secret_name}
        AND last_error = ${CLEANUP_PENDING}
      RETURNING environment_id
    `.pipe(Effect.catch(failStorage));
    if (marked.length === 0) {
      const current = yield* readCleanupRow(environmentId);
      if (current === undefined || current.secret_name !== row.secret_name) {
        return yield* olderPairing();
      }
      if (cleanupPhase(current.last_error) === "confirmed") {
        return yield* finishConfirmed(environmentId, row.secret_name);
      }
      return yield* new PeerLinkError({
        reason: "storage",
        message: "The peer revoke was not recorded. Disconnect again to retry cleanup.",
      });
    }
    return yield* finishConfirmed(environmentId, row.secret_name);
  });

  const unlink = Effect.fn("PeerLinks.unlink")(function* (environmentId: EnvironmentId) {
    const stored = yield* readCleanupRow(environmentId);
    if (stored === undefined) return { removed: false, endedThere: false };
    if (cleanupPhase(stored.last_error) !== null) {
      return yield* continueCleanup(environmentId, stored);
    }
    // One statement disables the usable link and leaves the cleanup record.
    const begun = yield* sql<PeerLinkRow>`
        UPDATE peer_environment_links
        SET last_error = ${CLEANUP_PENDING}
        WHERE environment_id = ${environmentId}
          AND secret_name = ${stored.secret_name}
          AND (last_error IS NULL OR (
            last_error <> ${CLEANUP_PENDING} AND last_error <> ${CLEANUP_CONFIRMED}
          ))
        RETURNING *
      `.pipe(Effect.catch(failStorage));
    const started = begun[0];
    if (started === undefined) {
      const again = yield* readCleanupRow(environmentId);
      if (again === undefined || again.secret_name !== stored.secret_name) {
        return yield* olderPairing();
      }
      if (cleanupPhase(again.last_error) === null) {
        return { removed: false, endedThere: false };
      }
      return yield* continueCleanup(environmentId, again);
    }
    return yield* continueCleanup(environmentId, { ...started, last_error: CLEANUP_PENDING });
  });

  return unlink;
};
