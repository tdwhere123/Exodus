import { assert, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  EntityVersion,
  RequestId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  MainUpdateModelCommand,
  SegmentSwitchResult,
  type SegmentCommand,
} from "@exodus/contracts/conversation";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerWithManagedFolders,
  mainCaller,
  projectA,
  projectB,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { makeSegmentDispatch } from "../../../src/conversation/segment/segmentService.ts";

type SegmentTestCommandTag = SegmentCommand["command"] | typeof MainUpdateModelCommand;

const request = <K extends SegmentTestCommandTag>(
  id: string,
  version: number | null,
  command: K,
  payload: CommandEnvelope<K>["payload"],
): CommandEnvelope<K> =>
  ({
    requestId: RequestId.make(id),
    expectedVersion: version === null ? null : EntityVersion.make(version),
    command,
    payload,
  }) as CommandEnvelope<K>;
const decodeSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);

const scratchFolders = Layer.effect(
  ManagedProjectFolders,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs
      .makeTempDirectoryScoped({ prefix: "segment-fixture-" })
      .pipe(Effect.orDie);
    return ManagedProjectFolders.of({
      ensureScratchRoot: Effect.succeed("/tmp/scratch"),
      folderForThread: Effect.fn("SegmentTest.folderForThread")(function* ({ threadId }) {
        const path = `${root}/${threadId}`;
        yield* fs.makeDirectory(path).pipe(Effect.orDie);
        return Option.some(path);
      }),
      namedProjectsRoot: root,
      scratchRoot: Effect.succeedSome(root),
      createNamedProject: () => Effect.die("Unexpected project creation"),
    });
  }),
).pipe(Layer.provide(NodeServices.layer));

it.effect("keeps versioned Main pointers isolated across project and projectless round-trips", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.makeTempDirectoryScoped();
    yield* insertBot(botId);
    yield* insertConversation(mainCaller.conversationId, "main", botId, null);
    const now = "2026-11-20T00:00:00.000Z";
    for (const projectId of [projectA, projectB]) {
      yield* sql`
        INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${projectId}, ${projectId}, ${cwd}, '[]', ${now}, ${now})
      `;
    }
    const dispatch = yield* makeSegmentDispatch();
    const model = {
      instanceId: ProviderInstanceId.make("pi"),
      model: "local/test",
      effort: "off",
    };
    const update = request("set-model", 1, "main.updateModel", { botId, defaultModel: model });
    const receipt = yield* dispatch(update);
    assert.deepInclude(receipt.outcome, {
      kind: "success",
      value: { botId, version: EntityVersion.make(2), defaultModel: model },
    });
    assert.deepEqual(yield* dispatch(update), receipt);
    const switchProject = (id: string, version: number | null, projectId: ProjectId | null) =>
      dispatch(request(id, version, "segment.switchProject", { botId, projectId }));
    yield* sql`INSERT INTO exodus_bot_project_grants(bot_id,project_id,status,revision,created_at,updated_at)
      VALUES (${botId},${projectA},'revoked',1,${now},${now})`;
    const denied = yield* switchProject("denied", null, projectA);
    assert(denied.outcome.kind === "success");
    const pendingDenied = decodeSwitch(denied.outcome.value);
    assert(pendingDenied.kind === "project_grant_pending");
    assert.equal(pendingDenied.currentBindingId, null);
    assert.equal(pendingDenied.request.targetKind, "main_project_switch");
    assert.equal(pendingDenied.request.projectId, projectA);
    assert.equal(pendingDenied.request.status, "pending");
    assert.deepEqual(
      yield* sql`SELECT request_id FROM exodus_project_grant_requests WHERE status = 'pending'`,
      [{ request_id: pendingDenied.request.requestId }],
    );
    assert.deepEqual(yield* sql`SELECT binding_id FROM exodus_current_bindings`, []);
    assert.deepEqual(yield* sql`SELECT binding_id FROM exodus_execution_bindings`, []);
    yield* grantProject("grant-a");
    // Project B has default read access with no explicit grant.

    const personal = yield* switchProject("personal", null, null);
    assert(personal.outcome.kind === "success", JSON.stringify(personal.outcome));
    const personalBinding = decodeSwitch(personal.outcome.value);
    assert(personalBinding.kind === "switched");
    assert.equal(personalBinding.binding.projectId, null);

    const first = yield* switchProject("enter-a", 1, projectA);
    assert(first.outcome.kind === "success");
    const a = decodeSwitch(first.outcome.value);
    assert(a.kind === "switched");
    assert.equal(a.binding.version, 2);
    const b = yield* switchProject("enter-b", 2, projectB);
    assert(b.outcome.kind === "success");
    const resumed = yield* switchProject("resume-a", 3, projectA);
    assert(resumed.outcome.kind === "success");
    const back = decodeSwitch(resumed.outcome.value);
    assert(back.kind === "switched");
    assert.equal(back.action, "resumed");
    assert.equal(back.binding.bindingId, a.binding.bindingId);
    assert.isTrue(back.handoffPrepared);
    assert.deepEqual(yield* switchProject("resume-a", 3, projectA), resumed);
    const stale = yield* switchProject("stale", 3, null);
    assert.deepEqual(stale.outcome, {
      kind: "error",
      error: { _tag: "version_conflict", expectedVersion: 3, actualVersion: 4 },
    });
    const returnPersonal = yield* switchProject("return-personal", 4, null);
    assert(returnPersonal.outcome.kind === "success");
    const returned = decodeSwitch(returnPersonal.outcome.value);
    assert(returned.kind === "switched");
    assert.equal(returned.binding.bindingId, personalBinding.binding.bindingId);
    const opened = yield* dispatch(
      request("new-a", 5, "segment.openNew", { botId, projectId: projectA }),
    );
    assert(opened.outcome.kind === "success");
    const fresh = decodeSwitch(opened.outcome.value);
    assert(fresh.kind === "switched");
    assert.notEqual(fresh.binding.threadId, a.binding.threadId);

    const restored = yield* dispatch(
      request("restore-first-a", 6, "segment.restore", {
        botId,
        bindingId: a.binding.bindingId,
      }),
    );
    assert(restored.outcome.kind === "success");
    const old = decodeSwitch(restored.outcome.value);
    assert(old.kind === "switched");
    assert.equal(old.binding.bindingId, a.binding.bindingId);
    const currentProjectless = yield* switchProject("leave-for-personal", 7, null);
    assert(currentProjectless.outcome.kind === "success");
    const unbound = yield* sql`SELECT thread_id FROM exodus_threads`;
    assert.deepEqual(unbound, []);
    const anchors =
      yield* sql`SELECT anchor_id FROM exodus_chapter_anchors WHERE binding_id = ${a.binding.bindingId}`;
    assert.lengthOf(anchors, 2);
    yield* revokeProject("revoke-a", { expectedVersion: 2 });
    const revoked = yield* switchProject("try-revoked", 8, projectA);
    assert(revoked.outcome.kind === "success");
    assert.equal(decodeSwitch(revoked.outcome.value).kind, "project_grant_pending");
    const forbiddenRestore = yield* dispatch(
      request("restore-revoked", 8, "segment.restore", {
        botId,
        bindingId: a.binding.bindingId,
      }),
    );
    assert.equal(forbiddenRestore.outcome.kind, "error");
    yield* sql`
      UPDATE exodus_execution_bindings SET status = 'valid', invalidation_reason = NULL
      WHERE binding_id = ${a.binding.bindingId}
    `;
    const staleRestore = yield* dispatch(
      request("restore-with-stale-binding", 8, "segment.restore", {
        botId,
        bindingId: a.binding.bindingId,
      }),
    );
    assert(staleRestore.outcome.kind === "success");
    assert.equal(decodeSwitch(staleRestore.outcome.value).kind, "project_grant_required");
  }).pipe(
    Effect.provide(
      Layer.merge(layerWithManagedFolders(scratchFolders), scratchFolders).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

const prepareProjectSegments = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped();
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* grantProject("grant-a");
  yield* grantProject("grant-b", { projectId: projectB });
  const now = "2026-11-20T00:00:00.000Z";
  for (const projectId of [projectA, projectB]) {
    yield* sql`
      INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, ${projectId}, ${cwd}, '[]', ${now}, ${now})
    `;
  }
  const dispatch = yield* makeSegmentDispatch();
  const opened = yield* dispatch(
    request("enter-a", null, "segment.switchProject", { botId, projectId: projectA }),
  );
  assert(opened.outcome.kind === "success");
  const original = decodeSwitch(opened.outcome.value);
  assert(original.kind === "switched");
  return { sql, dispatch, original, now };
});

it.effect(
  "starts fresh after selective revocation but permits explicit restoration of an older safe segment",
  () =>
    Effect.gen(function* () {
      const { sql, dispatch, original, now } = yield* prepareProjectSegments;
      const next = yield* dispatch(
        request("new-a", 1, "segment.openNew", { botId, projectId: projectA }),
      );
      assert(next.outcome.kind === "success");
      const latest = decodeSwitch(next.outcome.value);
      assert(latest.kind === "switched");
      yield* sql`
        INSERT INTO exodus_binding_source_dependencies (binding_id, project_id, recorded_at)
        VALUES (${latest.binding.bindingId}, ${projectB}, ${now})
      `;
      const left = yield* dispatch(
        request("leave-a", 2, "segment.switchProject", { botId, projectId: null }),
      );
      assert(left.outcome.kind === "success");
      const revoked = yield* revokeProject("revoke-b", { projectId: projectB });
      assert(revoked.outcome.kind === "success");

      const returned = yield* dispatch(
        request("back-to-a", 3, "segment.switchProject", { botId, projectId: projectA }),
      );
      assert(returned.outcome.kind === "success");
      const fresh = decodeSwitch(returned.outcome.value);
      assert(fresh.kind === "switched");
      assert.equal(fresh.action, "created");
      assert.notEqual(fresh.binding.threadId, original.binding.threadId);
      assert.notEqual(fresh.binding.threadId, latest.binding.threadId);
      const blocked = yield* dispatch(
        request("restore-latest", 4, "segment.restore", {
          botId,
          bindingId: latest.binding.bindingId,
        }),
      );
      assert.equal(blocked.outcome.kind, "error");
      const restore = yield* dispatch(
        request("restore-first", 4, "segment.restore", {
          botId,
          bindingId: original.binding.bindingId,
        }),
      );
      assert(restore.outcome.kind === "success");
      const restored = decodeSwitch(restore.outcome.value);
      assert(restored.kind === "switched");
      assert.equal(restored.binding.bindingId, original.binding.bindingId);
    }).pipe(
      Effect.provide(Layer.merge(layerWithManagedFolders(scratchFolders), NodeServices.layer)),
    ),
);

it.effect.each(["segment.switchProject", "segment.restore"] as const)(
  "%s replaces a binding whose delivered handoff can no longer be replayed",
  (command) =>
    Effect.gen(function* () {
      const { sql, dispatch, original, now } = yield* prepareProjectSegments;
      const left = yield* dispatch(
        request("enter-b", 1, "segment.switchProject", { botId, projectId: projectB }),
      );
      assert(left.outcome.kind === "success");
      yield* sql`
        INSERT INTO exodus_handoff_evidence (
          handoff_id, conversation_id, target_binding_id, target_run_id, reason,
          included_sources_json, created_at, delivered_at
        ) VALUES (
          'delivered-unsafe', ${mainCaller.conversationId}, ${original.binding.bindingId},
          'run-that-saw-source', 'project_switch_resume',
          '[{"sourceId":"deleted-source","revision":1}]', ${now}, ${now}
        )
      `;

      const switched = yield* dispatch(
        command === "segment.restore"
          ? request("return-a", 2, command, {
              botId,
              bindingId: original.binding.bindingId,
            })
          : request("return-a", 2, command, {
              botId,
              projectId: projectA,
            }),
      );
      assert(switched.outcome.kind === "success");
      const replacement = decodeSwitch(switched.outcome.value);
      assert(replacement.kind === "switched");
      assert.equal(replacement.action, "created");
      assert.equal(replacement.binding.projectId, projectA);
      assert.notEqual(replacement.binding.bindingId, original.binding.bindingId);
      assert.notEqual(replacement.binding.threadId, original.binding.threadId);
      assert.isTrue(replacement.handoffPrepared);
      assert.deepEqual(
        yield* sql`
          SELECT status, invalidation_reason FROM exodus_execution_bindings
          WHERE binding_id = ${original.binding.bindingId}
        `,
        [{ status: "invalidated", invalidation_reason: "handoff_source_changed" }],
      );
      assert.deepEqual(
        yield* sql`
          SELECT binding_id FROM exodus_current_bindings WHERE conversation_id = ${mainCaller.conversationId}
        `,
        [{ binding_id: replacement.binding.bindingId }],
      );
      assert.deepEqual(
        yield* sql`
          SELECT target_binding_id FROM exodus_handoff_evidence WHERE handoff_id = ${replacement.handoffId}
        `,
        [{ target_binding_id: replacement.binding.bindingId }],
      );
    }).pipe(
      Effect.provide(Layer.merge(layerWithManagedFolders(scratchFolders), NodeServices.layer)),
    ),
);
