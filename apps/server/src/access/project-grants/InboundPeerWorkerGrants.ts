import { AuthAccessReadScope, AuthAccessWriteScope } from "@exodus/contracts/access";
import { ExplicitPiModelSelection, ToolId } from "@exodus/contracts/execution";
import { AuthSessionId, PositiveInt, ProjectId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";
import { canonicalizeToolId, resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";

import {
  isVerifiedHumanOperatePrincipal,
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../session/HumanPrincipal.ts";
import { AuthSessionRepository } from "../session/store/AuthSessions.ts";

const DelegatedAlias = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((alias) => alias.trim() === alias && !/\p{Cc}/u.test(alias), {
    expected: "an exact delegated alias",
  }),
);

const GrantKey = Schema.Struct({
  peerSessionId: AuthSessionId,
  delegatedAlias: DelegatedAlias,
  projectId: ProjectId,
});
export type InboundPeerWorkerGrantKey = typeof GrantKey.Type;

const GrantProfile = Schema.Struct({
  modelSelection: ExplicitPiModelSelection,
  workspaceStrategy: Schema.Literals(["worktree", "project_root"]),
  access: Schema.Literals(["read-only", "approval-required", "auto-accept-edits"]),
  // Optional while older local grants are read, with absence treated as an empty ceiling.
  allowedToolIds: Schema.optionalKey(Schema.Array(ToolId)),
});
export type InboundPeerWorkerProfile = typeof GrantProfile.Type;

const ProfileJson = Schema.fromJsonString(GrantProfile);
const encodeProfile = Schema.encodeEffect(ProfileJson);
const StoredGrant = Schema.Struct({
  ...GrantKey.fields,
  grantId: Schema.String,
  projectRoot: Schema.String,
  profile: ProfileJson,
  status: Schema.Literals(["active", "revoked"]),
  revision: PositiveInt,
  approvedBySessionId: AuthSessionId,
  revokedBySessionId: Schema.NullOr(AuthSessionId),
  revokedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type InboundPeerWorkerGrant = typeof StoredGrant.Type;
/** Composition supplies the receiver executor hook; production dispatch remains unavailable. */
export const InboundPeerWorkerRevocation = Context.Reference<
  (grant: InboundPeerWorkerGrant) => Effect.Effect<void, "unavailable", SqlClient.SqlClient>
>("@exodus/server/access/InboundPeerWorkerRevocation", { defaultValue: () => () => Effect.void });
const decodeGrant = Schema.decodeUnknownEffect(StoredGrant);
const decodeKey = Schema.decodeUnknownEffect(GrantKey);
const decodeRevision = Schema.decodeUnknownEffect(PositiveInt);

const exactToolIds = (ids: ReadonlyArray<string> | undefined): ReadonlyArray<ToolId> | null => {
  if (ids === undefined) return [];
  try {
    const ceiling = resolveToolCeiling({ allowedToolIds: ids });
    if (ceiling.size !== ids.length || ids.some((id) => canonicalizeToolId(id) !== id)) return null;
    return ids as ReadonlyArray<ToolId>;
  } catch {
    return null;
  }
};

const COLUMNS = `
  grant_id AS grantId, peer_session_id AS peerSessionId, delegated_alias AS delegatedAlias,
  project_id AS projectId, project_root AS projectRoot, profile_json AS profile, status, revision,
  approved_by_session_id AS approvedBySessionId, revoked_by_session_id AS revokedBySessionId,
  revoked_at AS revokedAt, created_at AS createdAt, updated_at AS updatedAt
`;

export class InboundPeerWorkerGrantError extends Schema.TaggedError<
  InboundPeerWorkerGrantError,
  { readonly brand: unique symbol }
>()("InboundPeerWorkerGrantError", {
  code: Schema.Literals(["denied", "invalid_target", "revision_conflict", "cancellation_pending"]),
}) {}

const requireOwnerWrite = (principal: VerifiedHumanPrincipal) =>
  isVerifiedHumanOperatePrincipal(principal) && principal.scopes.includes(AuthAccessWriteScope)
    ? Effect.void
    : Effect.fail(new InboundPeerWorkerGrantError({ code: "denied" }));

const exactKey = Effect.fn("InboundPeerWorkerGrants.exactKey")(function* (
  key: InboundPeerWorkerGrantKey,
) {
  const decoded = yield* decodeKey(key);
  // Identity decoders normalize input; grant lookup must not create any aliases.
  if (key.peerSessionId !== decoded.peerSessionId || key.projectId !== decoded.projectId) {
    return yield* new InboundPeerWorkerGrantError({ code: "invalid_target" });
  }
  return decoded;
});

const exactScope = (sql: SqlClient.SqlClient, key: InboundPeerWorkerGrantKey) =>
  sql`peer_session_id = ${key.peerSessionId} AND delegated_alias = ${key.delegatedAlias}
      AND project_id = ${key.projectId}`;

const activeProjectRoot = Effect.fn("InboundPeerWorkerGrants.activeProjectRoot")(function* (
  projectId: ProjectId,
) {
  const sql = yield* SqlClient.SqlClient;
  const [project] = yield* sql<{ readonly workspace_root: string }>`
    SELECT workspace_root FROM exodus_projects
    WHERE project_id = ${projectId} AND deleted_at IS NULL AND archived_at IS NULL
  `;
  return project?.workspace_root;
});

/** Receiver-internal; callers use the same transaction as their authority check/admission. */
export const readLiveInboundPeerWorkerGrantInTx = Effect.fn("InboundPeerWorkerGrants.readLive")(
  function* (input: InboundPeerWorkerGrantKey, capability: "read" | "dispatch") {
    const key = yield* exactKey(input);
    const authSessions = yield* Effect.serviceOption(AuthSessionRepository);
    if (Option.isNone(authSessions)) return undefined;
    if (
      !(yield* authSessions.value.isLiveInboundPeer({
        sessionId: key.peerSessionId,
        now: yield* DateTime.now,
      }))
    ) {
      return undefined;
    }
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql`
      SELECT ${sql.unsafe(COLUMNS)} FROM inbound_peer_worker_grants
      WHERE ${exactScope(sql, key)} AND status = 'active'
    `;
    if (row === undefined) return undefined;
    const grant = yield* decodeGrant(row);
    if (
      (capability === "dispatch" && grant.profile.access === "read-only") ||
      (yield* activeProjectRoot(key.projectId)) !== grant.projectRoot
    ) {
      return undefined;
    }
    return grant;
  },
);

export const putInboundPeerWorkerGrant = Effect.fn("InboundPeerWorkerGrants.put")(function* (
  input: InboundPeerWorkerGrantKey & {
    readonly expectedRevision: number | null;
    readonly profile: InboundPeerWorkerProfile;
  },
  principal: VerifiedHumanPrincipal,
) {
  yield* requireOwnerWrite(principal);
  const key = yield* exactKey(input);
  const revision =
    input.expectedRevision === null ? null : yield* decodeRevision(input.expectedRevision);
  const profile = yield* encodeProfile(input.profile);
  if (
    input.profile.allowedToolIds !== undefined &&
    exactToolIds(input.profile.allowedToolIds) === null
  ) {
    return yield* new InboundPeerWorkerGrantError({ code: "invalid_target" });
  }
  const sql = yield* SqlClient.SqlClient;
  const authSessions = yield* AuthSessionRepository;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      if (!(yield* authSessions.isLiveInboundPeer({ sessionId: key.peerSessionId, now }))) {
        return yield* new InboundPeerWorkerGrantError({ code: "invalid_target" });
      }
      const projectRoot = yield* activeProjectRoot(key.projectId);
      if (projectRoot === undefined || projectRoot.length === 0) {
        return yield* new InboundPeerWorkerGrantError({ code: "invalid_target" });
      }
      const at = DateTime.formatIso(now);
      const [saved] =
        revision === null
          ? yield* sql`
              INSERT INTO inbound_peer_worker_grants (
                grant_id, peer_session_id, delegated_alias, project_id, project_root, profile_json,
                status, revision, approved_by_session_id, created_at, updated_at
              ) VALUES (
                ${uuidV4Unsafe()}, ${key.peerSessionId}, ${key.delegatedAlias}, ${key.projectId},
                ${projectRoot}, ${profile}, 'active', 1, ${principal.sessionId}, ${at}, ${at}
              )
              ON CONFLICT(peer_session_id, delegated_alias, project_id) DO NOTHING
              RETURNING ${sql.unsafe(COLUMNS)}
            `
          : yield* sql`
              UPDATE inbound_peer_worker_grants
              SET project_root = ${projectRoot}, profile_json = ${profile}, status = 'active',
                  revision = revision + 1, approved_by_session_id = ${principal.sessionId},
                  revoked_by_session_id = NULL, revoked_at = NULL, updated_at = ${at}
              WHERE ${exactScope(sql, key)} AND revision = ${revision}
              RETURNING ${sql.unsafe(COLUMNS)}
            `;
      if (saved === undefined) {
        return yield* new InboundPeerWorkerGrantError({ code: "revision_conflict" });
      }
      return yield* decodeGrant(saved);
    }),
  );
});

export const revokeInboundPeerWorkerGrant = Effect.fn("InboundPeerWorkerGrants.revoke")(function* (
  input: InboundPeerWorkerGrantKey & { readonly expectedRevision: number },
  principal: VerifiedHumanPrincipal,
) {
  yield* requireOwnerWrite(principal);
  const key = yield* exactKey(input);
  const revision = yield* decodeRevision(input.expectedRevision);
  const sql = yield* SqlClient.SqlClient;
  if (Option.isSome(yield* Effect.serviceOption(sql.transactionService))) {
    return yield* new InboundPeerWorkerGrantError({ code: "denied" });
  }
  const revoked = yield* sql.withTransaction(
    Effect.gen(function* () {
      const at = DateTime.formatIso(yield* DateTime.now);
      const [revoked] = yield* sql`
        UPDATE inbound_peer_worker_grants
        SET status = 'revoked', revision = revision + 1, revoked_at = ${at}, updated_at = ${at},
            revoked_by_session_id = ${principal.sessionId}
        WHERE ${exactScope(sql, key)} AND revision = ${revision} AND status = 'active'
        RETURNING ${sql.unsafe(COLUMNS)}
      `;
      if (revoked === undefined) {
        return yield* new InboundPeerWorkerGrantError({ code: "revision_conflict" });
      }
      return yield* decodeGrant(revoked);
    }),
  );
  // The authority fence commits before contacting native execution. Failure never rolls it back.
  const cancel = yield* InboundPeerWorkerRevocation;
  yield* cancel(revoked).pipe(
    Effect.mapError(() => new InboundPeerWorkerGrantError({ code: "cancellation_pending" })),
  );
  return revoked;
});

export const listInboundPeerWorkerGrants = Effect.fn("InboundPeerWorkerGrants.list")(function* (
  peerSessionId: AuthSessionId,
  principal: VerifiedHumanPrincipal,
) {
  if (!isVerifiedHumanPrincipal(principal) || !principal.scopes.includes(AuthAccessReadScope)) {
    return yield* new InboundPeerWorkerGrantError({ code: "denied" });
  }
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT ${sql.unsafe(COLUMNS)} FROM inbound_peer_worker_grants
    WHERE peer_session_id = ${peerSessionId}
    ORDER BY project_id, delegated_alias
  `;
  return yield* Effect.forEach(rows, (row) => decodeGrant(row));
});
