import { expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import { AuthSessionId, ProjectId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  authorizeInboundPeerWorkerInTx,
  readInboundPeerWorkerToolIdsInTx,
  type InboundPeerWorkerExecutionOwner,
} from "../../src/access/InboundPeerWorkerAuthorization.ts";
import {
  putInboundPeerWorkerGrant,
  revokeInboundPeerWorkerGrant,
} from "../../src/access/project-grants/InboundPeerWorkerGrants.ts";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import * as AuthSessions from "../../src/access/session/store/AuthSessions.ts";
import { runMigrations } from "../../src/composition/startup/migrations/Migrations.ts";

const layer = Layer.provideMerge(
  AuthSessions.layer,
  NodeSqliteClient.layer({ filename: ":memory:" }),
);
const principal = verifyHumanOperatePrincipal({
  sessionId: "verified-owner",
  subject: "owner",
  scopes: [
    AuthAccessReadScope,
    AuthAccessWriteScope,
    AuthOrchestrationReadScope,
    AuthOrchestrationOperateScope,
  ],
})!;
const key = {
  peerSessionId: AuthSessionId.make("verified-peer"),
  delegatedAlias: "sender-alias",
  projectId: ProjectId.make("receiver-project"),
};
const profile = {
  modelSelection: {
    instanceId: ProviderInstanceId.make("pi"),
    model: "local/scripted",
    effort: "off" as const,
  },
  workspaceStrategy: "project_root" as const,
  access: "auto-accept-edits" as const,
  allowedToolIds: [ToolId.make("read"), ToolId.make("write")],
};
const seed = Effect.fn("InboundPeerWorkerAuthorizationTest.seed")(function* () {
  yield* runMigrations();
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES (${key.projectId},'Receiver','/receiver','[]','2026-12-01','2026-12-01')`;
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const now = yield* DateTime.now;
  yield* sessions.create({
    sessionId: key.peerSessionId,
    subject: "mcp-client",
    method: "bearer-access-token",
    scopes: [],
    client: {
      label: "peer",
      ipAddress: null,
      userAgent: null,
      deviceType: "bot",
      os: null,
      browser: null,
    },
    issuedAt: now,
    expiresAt: DateTime.addDuration(now, Duration.hours(1)),
    peerLinkAttested: true,
  });
  const grant = yield* putInboundPeerWorkerGrant(
    { ...key, expectedRevision: null, profile },
    principal,
  );
  return {
    ...key,
    kind: "inbound_peer_worker",
    grantId: grant.grantId,
    grantRevision: grant.revision,
    effectiveToolIds: profile.allowedToolIds,
  } satisfies InboundPeerWorkerExecutionOwner;
});
const check = Effect.fn("InboundPeerWorkerAuthorizationTest.check")(function* (
  owner: InboundPeerWorkerExecutionOwner,
) {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(authorizeInboundPeerWorkerInTx(owner, { kind: "send" }));
});

it.effect("denies the live send verifier immediately after revocation and after re-grant", () =>
  Effect.gen(function* () {
    const owner = yield* seed();
    expect(yield* check(owner)).toBe(true);
    const revoked = yield* revokeInboundPeerWorkerGrant(
      { ...key, expectedRevision: owner.grantRevision },
      principal,
    );
    expect(yield* check(owner)).toBe(false);
    const replacement = yield* putInboundPeerWorkerGrant(
      { ...key, expectedRevision: revoked.revision, profile },
      principal,
    );
    expect(yield* check(owner)).toBe(false);
    expect(yield* check({ ...owner, grantRevision: replacement.revision })).toBe(true);
    const sql = yield* SqlClient.SqlClient;
    const [bots] = yield* sql<{ count: number }>`SELECT COUNT(*) AS count FROM exodus_bots`;
    expect(bots?.count).toBe(0);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "denies identity substitution, private Bot access, ungranted projects and ceiling escalation",
  () =>
    Effect.gen(function* () {
      const owner = yield* seed();
      for (const changed of [
        { ...owner, peerSessionId: AuthSessionId.make("other-peer") },
        { ...owner, delegatedAlias: "other-alias" },
        { ...owner, projectId: ProjectId.make("other-project") },
        { ...owner, grantId: "other-grant" },
        { ...owner, grantRevision: owner.grantRevision + 1 },
        { ...owner, effectiveToolIds: [ToolId.make("bash")] },
      ])
        expect(yield* check(changed)).toBe(false);
      expect(yield* authorizeInboundPeerWorkerInTx(owner, { kind: "bot_private" })).toBe(false);
      expect(
        yield* authorizeInboundPeerWorkerInTx(owner, {
          kind: "project",
          projectId: ProjectId.make("other-project"),
        }),
      ).toBe(false);
      expect(
        yield* authorizeInboundPeerWorkerInTx(owner, { kind: "project", projectId: key.projectId }),
      ).toBe(true);
      expect(yield* authorizeInboundPeerWorkerInTx(owner, { kind: "tool", toolId: "read" })).toBe(
        true,
      );
      expect(
        yield* authorizeInboundPeerWorkerInTx(owner, { kind: "tool", toolId: "bot.persona.read" }),
      ).toBe(false);
      const empty = { ...owner, effectiveToolIds: [] };
      expect(yield* check(empty)).toBe(true);
      expect(yield* readInboundPeerWorkerToolIdsInTx(empty)).toEqual([]);
      expect(yield* authorizeInboundPeerWorkerInTx(empty, { kind: "tool", toolId: "read" })).toBe(
        false,
      );
      // Simulate missing persisted evidence at the runtime trust boundary.
      expect(
        yield* check({
          ...owner,
          effectiveToolIds: undefined,
        } as unknown as InboundPeerWorkerExecutionOwner),
      ).toBe(false);
      const sessions = yield* AuthSessions.AuthSessionRepository;
      yield* sessions.revoke({ sessionId: key.peerSessionId, revokedAt: yield* DateTime.now });
      expect(yield* check(owner)).toBe(false);
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps a read-only live grant from authorizing write tools", () =>
  Effect.gen(function* () {
    const owner = yield* seed();
    const grant = yield* putInboundPeerWorkerGrant(
      {
        ...key,
        expectedRevision: owner.grantRevision,
        profile: { ...profile, access: "read-only" },
      },
      principal,
    );
    const narrowed = { ...owner, grantRevision: grant.revision };
    expect(yield* check(narrowed)).toBe(true);
    expect(yield* readInboundPeerWorkerToolIdsInTx(narrowed)).toEqual([ToolId.make("read")]);
  }).pipe(Effect.provide(layer)),
);
