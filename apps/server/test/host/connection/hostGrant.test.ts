import { assert, it } from "@effect/vitest";
import { EnvironmentId, Revision } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as BotHostGrants from "../../../src/access/project-grants/BotHostGrants.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { hostProfileCacheFresh } from "../../../src/host/connection/peer/ExecutionHostRegistry.ts";
import {
  botId,
  grantProject,
  layer,
  mainCaller,
  projectA,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";

const remoteEnvironmentId = EnvironmentId.make("env:remote-ssh");

it.effect("keeps a local project grant from authorizing a remote binding", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* grantProject("request:grant");
    const sql = yield* SqlClient.SqlClient;
    const authorization = yield* SourceAuthorization.SourceAuthorization;
    const grants = yield* BotHostGrants.BotHostGrants;
    const [binding] = yield* sql<{ readonly environment_id: string }>`
      SELECT environment_id FROM exodus_execution_bindings WHERE binding_id = ${mainCaller.bindingId}
    `;
    assert.equal(binding?.environment_id, "local");
    assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
      decision: "allow",
      subject: "exodus",
    });

    yield* sql`
      UPDATE exodus_execution_bindings
      SET environment_id = ${remoteEnvironmentId}
      WHERE binding_id = ${mainCaller.bindingId}
    `;
    assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
      decision: "deny",
      reason: "host_grant_missing",
    });

    const granted = yield* grants.grant({
      botId,
      environmentId: remoteEnvironmentId,
      projectId: null,
      capabilityCeiling: ["read"],
      expectedRevision: null,
    });
    assert.equal(granted.revision, Revision.make(1));
    assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
      decision: "allow",
      subject: "exodus",
    });

    yield* grants.revoke({
      botId,
      environmentId: remoteEnvironmentId,
      projectId: null,
      expectedRevision: granted.revision,
    });
    assert.deepEqual(yield* authorization.authorizeProjectAccess(mainCaller, projectA), {
      decision: "deny",
      reason: "host_grant_revoked",
    });
  }).pipe(Effect.provide(BotHostGrants.layer.pipe(Layer.provideMerge(layer)))),
);

it("keeps a host profile sample fresh for thirty seconds", () => {
  assert.isTrue(hostProfileCacheFresh(1_000, 30_999));
  assert.isFalse(hostProfileCacheFresh(1_000, 31_000));
});
