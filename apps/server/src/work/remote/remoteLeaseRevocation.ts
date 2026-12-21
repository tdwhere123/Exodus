import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  InboundPeerWorkerRevocation,
  type InboundPeerWorkerGrant,
} from "../../access/project-grants/InboundPeerWorkerGrants.ts";
import { acceptanceOf, readRemoteAcceptClaim } from "./remoteAcceptClaims.ts";
import { RemoteWorkerExecutor, type RemoteWorkerExecutorShape } from "./remoteLease.ts";
import {
  insertLeaseReceipt,
  persistReceipt,
  readLease,
  sameReceiptIdentity,
} from "./remoteLeaseStorage.ts";

/** Also callable at receiver startup/retry: stale claims remain durable cancellation work. */
export const reconcileRevokedRemoteWorkerLeases = Effect.fn("RemoteWorkerLease.reconcileRevoked")(
  function* (executor: RemoteWorkerExecutorShape, grantId?: string) {
    const sql = yield* SqlClient.SqlClient;
    const claims = yield* sql<{ readonly receipt_key: string }>`
      SELECT c.receipt_key FROM remote_worker_accept_claims c
      JOIN inbound_peer_worker_grants g
        ON g.peer_session_id = c.peer_client_id AND g.delegated_alias = c.bot_id
          AND g.project_id = c.project_id
      LEFT JOIN exodus_remote_worker_leases l ON l.receipt_key = c.receipt_key
      WHERE (g.status = 'revoked' OR g.revision IS NOT CASE WHEN json_valid(c.payload_digest)
        THEN json_extract(c.payload_digest, '$.revision') END)
        AND (${grantId ?? null} IS NULL OR g.grant_id = ${grantId ?? null})
        AND (l.receipt_key IS NULL OR l.phase IN ('running', 'unknown'))
    `;
    let pending = false;
    for (const { receipt_key: receiptKey } of claims) {
      const stopped = yield* executor.stop(receiptKey).pipe(Effect.result);
      if (stopped._tag === "Failure" || stopped.success.phase === "running") {
        pending = true;
        continue;
      }
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const row = yield* readLease(receiptKey);
          const now = DateTime.formatIso(yield* DateTime.now);
          if (row !== undefined) {
            if (!sameReceiptIdentity(row, stopped.success)) {
              pending = true;
              return;
            }
            if (row.phase === "running" || row.phase === "unknown") {
              yield* persistReceipt(row, stopped.success, now);
            }
            return;
          }
          const claim = yield* readRemoteAcceptClaim(receiptKey);
          const acceptance = claim === undefined ? null : acceptanceOf(claim);
          if (claim === undefined || acceptance === null) return;
          yield* insertLeaseReceipt(
            {
              receiptKey,
              projectId: claim.project_id,
              delegatedBotId: claim.bot_id,
              workspaceStrategy: acceptance.workspaceStrategy,
              completionWake: acceptance.completionWake,
            },
            stopped.success,
            now,
            { sessionId: claim.peer_client_id, access: "full-access" },
          );
        }),
      );
    }
    if (pending) return yield* Effect.fail("unavailable" as const);
  },
);

/** Bind this callback to InboundPeerWorkerRevocation in receiver composition. */
export const remoteWorkerRevocationHook = (executor: RemoteWorkerExecutorShape) =>
  Effect.fn("RemoteWorkerLease.revokeGrant")(function* (grant: InboundPeerWorkerGrant) {
    yield* reconcileRevokedRemoteWorkerLeases(executor, grant.grantId).pipe(
      Effect.mapError(() => "unavailable" as const),
    );
  });

/** Wires receiver-owned cancellation for revoked grants and reconciles pending cancellations on startup. */
export const layerRemoteWorkerRevocation = Layer.effect(
  InboundPeerWorkerRevocation,
  Effect.gen(function* () {
    const executor = yield* RemoteWorkerExecutor;
    yield* reconcileRevokedRemoteWorkerLeases(executor).pipe(Effect.ignore);
    return remoteWorkerRevocationHook(executor);
  }),
);
