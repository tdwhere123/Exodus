import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { AuthSessionId, ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import {
  listInboundPeerWorkerGrants,
  putInboundPeerWorkerGrant,
  readLiveInboundPeerWorkerGrantInTx,
  revokeInboundPeerWorkerGrant,
  type InboundPeerWorkerProfile,
} from "../../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../../src/access/session/store/AuthSessions.ts";
import InboundPeerSessionAttestation from "../../../src/composition/startup/migrations/access/036_InboundPeerSessionAttestation.ts";
import InboundPeerWorkerGrants from "../../../src/composition/startup/migrations/access/037_InboundPeerWorkerGrants.ts";

const sqlite = NodeSqliteClient.layer({ filename: ":memory:" });
const layer = Layer.provideMerge(AuthSessions.layer, sqlite);

const withAccessScopes = (write: boolean) =>
  verifyHumanOperatePrincipal({
    sessionId: "verified-owner",
    subject: "owner",
    scopes: [
      AuthAccessReadScope,
      AuthOrchestrationReadScope,
      AuthOrchestrationOperateScope,
      ...(write ? [AuthAccessWriteScope] : []),
    ],
  })!;
const owner = withAccessScopes(true);
const readonly = withAccessScopes(false);
const projectId = ProjectId.make("receiver-project");
const otherProject = ProjectId.make("other-receiver-project");
const peerSessionId = AuthSessionId.make("receiver-verified-peer");
const otherPeer = AuthSessionId.make("receiver-other-peer");
const ordinaryAgent = AuthSessionId.make("receiver-ordinary-agent");
const expiredPeer = AuthSessionId.make("receiver-expired-peer");
const key = { peerSessionId, delegatedAlias: "sender-local-alias", projectId };
const profile: InboundPeerWorkerProfile = {
  modelSelection: {
    instanceId: ProviderInstanceId.make("pi-local"),
    model: "local/scripted",
    effort: "off",
  },
  workspaceStrategy: "worktree",
  access: "approval-required",
};

const seed = Effect.fn("InboundPeerWorkerGrantsTest.seed")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Use real repository SQL and both migrations on the required SQLite columns.
  yield* sql`
    CREATE TABLE auth_sessions (
      session_id TEXT PRIMARY KEY, subject TEXT NOT NULL, scopes TEXT NOT NULL, method TEXT NOT NULL,
      client_label TEXT, client_ip_address TEXT, client_user_agent TEXT, client_device_type TEXT,
      client_os TEXT, client_browser TEXT, issued_at TEXT NOT NULL, expires_at TEXT NOT NULL,
      last_connected_at TEXT, revoked_at TEXT, proof_key_thumbprint TEXT
    )
  `;
  yield* sql`
    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY, workspace_root TEXT NOT NULL, deleted_at TEXT, archived_at TEXT
    )
  `;
  yield* InboundPeerSessionAttestation;
  yield* InboundPeerWorkerGrants;
  yield* sql`
    INSERT INTO projection_projects (project_id, workspace_root)
    VALUES (${projectId}, '/receiver/project'), (${otherProject}, '/receiver/other')
  `;
  const auth = yield* AuthSessions.AuthSessionRepository;
  const now = yield* DateTime.now;
  for (const sessionId of [peerSessionId, otherPeer, ordinaryAgent, expiredPeer]) {
    yield* auth.create({
      sessionId,
      subject: "mcp-client",
      method: "bearer-access-token",
      scopes: [],
      client: {
        label: "same label",
        ipAddress: null,
        userAgent: null,
        deviceType: "bot",
        os: null,
        browser: null,
      },
      issuedAt: DateTime.subtractDuration(now, Duration.hours(1)),
      expiresAt: sessionId === expiredPeer ? now : DateTime.addDuration(now, Duration.hours(1)),
      ...(sessionId === ordinaryAgent ? {} : { peerLinkAttested: true }),
    });
  }
});

const put = (expectedRevision: number | null, nextProfile = profile) =>
  putInboundPeerWorkerGrant({ ...key, expectedRevision, profile: nextProfile }, owner);

const read = (input = key, capability: "read" | "dispatch" = "dispatch") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(readLiveInboundPeerWorkerGrantInTx(input, capability));
  });

it.effect("admits only the exact attested peer, alias, project and supported capability", () =>
  Effect.gen(function* () {
    yield* seed();
    expect(yield* read()).toBeUndefined();
    const granted = yield* put(null);
    expect(granted).toMatchObject({
      ...key,
      projectRoot: "/receiver/project",
      profile,
      status: "active",
      revision: 1,
      approvedBySessionId: owner.sessionId,
    });
    expect(yield* read()).toEqual(granted);
    for (const wrongKey of [
      { ...key, peerSessionId: otherPeer },
      { ...key, peerSessionId: ordinaryAgent },
      { ...key, delegatedAlias: key.delegatedAlias.toUpperCase() },
      { ...key, projectId: otherProject },
    ]) {
      expect(yield* read(wrongKey)).toBeUndefined();
    }
    const second = yield* putInboundPeerWorkerGrant(
      { ...key, peerSessionId: otherPeer, expectedRevision: null, profile },
      owner,
    );
    expect(second.grantId).not.toBe(granted.grantId);
    expect(yield* read({ ...key, peerSessionId: otherPeer })).toEqual(second);
    const readOnly = yield* put(1, {
      ...profile,
      access: "read-only",
      workspaceStrategy: "project_root",
    });
    expect(yield* read(key, "read")).toEqual(readOnly);
    expect(yield* read(key, "dispatch")).toBeUndefined();
  }).pipe(Effect.provide(layer)),
);

it.effect("requires an authorized owner, a live attested peer and an active exact project", () =>
  Effect.gen(function* () {
    yield* seed();
    const sql = yield* SqlClient.SqlClient;
    const aclDenied = yield* Effect.result(
      putInboundPeerWorkerGrant({ ...key, expectedRevision: null, profile }, readonly),
    );
    expect(Result.getFailure(aclDenied)).toMatchObject({
      value: { _tag: "InboundPeerWorkerGrantError", code: "denied" },
    });
    for (const wrongKey of [
      { ...key, peerSessionId: ordinaryAgent },
      { ...key, peerSessionId: expiredPeer },
      { ...key, projectId: ProjectId.make("absent-receiver-project") },
    ]) {
      const result = yield* Effect.result(
        putInboundPeerWorkerGrant({ ...wrongKey, expectedRevision: null, profile }, owner),
      );
      expect(Result.getFailure(result)).toMatchObject({ value: { code: "invalid_target" } });
    }
    yield* sql`UPDATE projection_projects SET archived_at = 'archived' WHERE project_id = ${projectId}`;
    const archived = yield* Effect.result(put(null));
    expect(Result.getFailure(archived)).toMatchObject({ value: { code: "invalid_target" } });
    expect(yield* listInboundPeerWorkerGrants(peerSessionId, owner)).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects stale revisions and keeps revocation effective across regrant", () =>
  Effect.gen(function* () {
    yield* seed();
    const first = yield* put(null);
    const duplicate = yield* Effect.result(put(null));
    expect(Result.getFailure(duplicate)).toMatchObject({ value: { code: "revision_conflict" } });
    const writes = yield* Effect.all(
      [
        Effect.result(put(1, { ...profile, access: "auto-accept-edits" })),
        Effect.result(put(1, { ...profile, access: "read-only" })),
      ],
      { concurrency: 2 },
    );
    expect(writes.filter(Result.isSuccess)).toHaveLength(1);
    expect(writes.filter(Result.isFailure)).toHaveLength(1);
    const stale = yield* Effect.result(
      revokeInboundPeerWorkerGrant({ ...key, expectedRevision: 1 }, owner),
    );
    expect(Result.getFailure(stale)).toMatchObject({ value: { code: "revision_conflict" } });
    const revoked = yield* revokeInboundPeerWorkerGrant({ ...key, expectedRevision: 2 }, owner);
    expect(revoked).toMatchObject({
      grantId: first.grantId,
      status: "revoked",
      revision: 3,
      revokedBySessionId: owner.sessionId,
    });
    expect(yield* read(key, "read")).toBeUndefined();
    const restored = yield* put(3);
    expect(restored).toMatchObject({ grantId: first.grantId, revision: 4, revokedAt: null });
    expect(yield* read()).toEqual(restored);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "invalidates a persisted grant when the project root changes or the session is revoked",
  () =>
    Effect.gen(function* () {
      yield* seed();
      const sql = yield* SqlClient.SqlClient;
      yield* put(null);
      yield* sql`UPDATE projection_projects SET workspace_root = '/changed' WHERE project_id = ${projectId}`;
      expect(yield* read()).toBeUndefined();
      const changed = yield* put(1);
      expect(changed.projectRoot).toBe("/changed");
      expect(yield* read()).toEqual(changed);

      const auth = yield* AuthSessions.AuthSessionRepository;
      yield* auth.revoke({ sessionId: peerSessionId, revokedAt: yield* DateTime.now });
      expect(yield* read()).toBeUndefined();
      expect(yield* read({ ...key, peerSessionId: otherPeer })).toBeUndefined();
      const unavailable = yield* Effect.result(put(2));
      expect(Result.getFailure(unavailable)).toMatchObject({ value: { code: "invalid_target" } });
      const revoked = yield* revokeInboundPeerWorkerGrant({ ...key, expectedRevision: 2 }, owner);
      expect(revoked.status).toBe("revoked");
    }).pipe(Effect.provide(layer)),
);
