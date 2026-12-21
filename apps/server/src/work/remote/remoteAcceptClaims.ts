// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical payload identity hashing is synchronous and local.
import * as NodeCrypto from "node:crypto";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

type ClaimRejection = "denied" | "unavailable";

interface ClaimIdentity {
  readonly receiptKey: string;
  readonly peerClientId: string;
  readonly botId: string;
  readonly projectId: string;
  readonly projectRoot: string;
  readonly payloadDigest: string;
  readonly acceptance: typeof Acceptance.Type;
}

// The existing digest column stores this atomic digest/authority envelope; receipt_key is
// also the deterministic native dispatch/probe key. A bare legacy digest cannot recover authority.
const Acceptance = Schema.Struct({
  digest: Schema.String,
  grantId: Schema.String,
  revision: Schema.Number,
  workspaceStrategy: Schema.Literals(["project_root", "worktree", "isolated_scratch"]),
  completionWake: Schema.Literals(["origin", "never"]),
});
const decodeAcceptance = Schema.decodeUnknownOption(Schema.fromJsonString(Acceptance));
const encodeAcceptance = Schema.encodeSync(Schema.fromJsonString(Acceptance));
export const acceptanceOf = (row: ClaimRow) =>
  Option.getOrNull(decodeAcceptance(row.payload_digest));

interface ClaimRow {
  readonly peer_client_id: string;
  readonly bot_id: string;
  readonly project_id: string;
  readonly project_root: string;
  readonly payload_digest: string;
  readonly rejection: ClaimRejection | null;
}

export const remoteAcceptDigest = (input: {
  readonly workspaceRoot: string;
  readonly workspaceStrategy: string;
  readonly allowedToolIds: ReadonlyArray<string>;
  readonly prompt: string;
  readonly completionWake: string;
}) =>
  NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify([
        "remote-worker-accept:v1",
        input.workspaceRoot,
        input.workspaceStrategy,
        input.prompt,
        input.allowedToolIds,
        input.completionWake,
      ]),
      "utf8",
    )
    .digest("hex");

export const readRemoteAcceptClaim = Effect.fn("RemoteAcceptClaim.read")(function* (
  receiptKey: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<ClaimRow>`
    SELECT peer_client_id, bot_id, project_id, project_root, payload_digest, rejection
    FROM remote_worker_accept_claims
    WHERE receipt_key = ${receiptKey}
  `;
  return row;
});

export const matchesRemoteAcceptClaim = (row: ClaimRow, identity: ClaimIdentity) =>
  row.peer_client_id === identity.peerClientId &&
  row.bot_id === identity.botId &&
  row.project_id === identity.projectId &&
  row.project_root === identity.projectRoot &&
  (acceptanceOf(row)?.digest ?? row.payload_digest) === identity.payloadDigest;

/** Caller owns the top-level writer transaction; executor effects begin only after commit. */
export const insertRemoteAcceptClaim = Effect.fn("RemoteAcceptClaim.insert")(function* (
  claim: ClaimIdentity,
) {
  const sql = yield* SqlClient.SqlClient;
  const inserted = yield* sql<{ readonly receipt_key: string }>`
    INSERT INTO remote_worker_accept_claims (receipt_key, peer_client_id, bot_id, project_id, project_root, payload_digest)
    VALUES (${claim.receiptKey}, ${claim.peerClientId}, ${claim.botId}, ${claim.projectId}, ${claim.projectRoot}, ${encodeAcceptance(claim.acceptance)})
    ON CONFLICT (receipt_key) DO NOTHING
    RETURNING receipt_key
  `;
  return inserted.length === 1;
});

export const rejectRemoteAcceptClaim = Effect.fn("RemoteAcceptClaim.reject")(function* (
  claim: ClaimIdentity,
  rejection: ClaimRejection,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    UPDATE remote_worker_accept_claims
    SET rejection = ${rejection}
    WHERE receipt_key = ${claim.receiptKey}
      AND peer_client_id = ${claim.peerClientId}
      AND bot_id = ${claim.botId}
      AND project_id = ${claim.projectId}
      AND payload_digest = ${encodeAcceptance(claim.acceptance)}
      AND rejection IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_remote_worker_leases WHERE receipt_key = ${claim.receiptKey}
      )
  `;
});
