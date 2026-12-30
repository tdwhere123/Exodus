import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  SegmentSwitchResult,
  type SegmentCommand,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  RequestId,
  RunId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { MatterDraft } from "@exodus/contracts/work";
import {
  ApproveProjectGrantRequestCommand,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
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
  operatorPrincipal,
  projectA,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import {
  readCurrentMainBindingInTx,
  readMainSegmentInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { resolveMainSendTargetInTx } from "../../../src/conversation/main/mainContext.ts";
import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { makeSegmentDispatch } from "../../../src/conversation/segment/segmentService.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import { canonicalLocalWorkLocation } from "../../../src/workspace/location/workLocationPolicy.ts";

type SegmentTestCommandTag = SegmentCommand["command"];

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
      .makeTempDirectoryScoped({ prefix: "main-matter-continuity-" })
      .pipe(Effect.orDie);
    return ManagedProjectFolders.of({
      ensureScratchRoot: Effect.succeed("/tmp/scratch"),
      folderForThread: Effect.fn("MainMatterContinuity.folderForThread")(function* ({ threadId }) {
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

const runtime = Layer.merge(layerWithManagedFolders(scratchFolders), scratchFolders).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "main-matter-continuity-state-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const draft = (title: string): MatterDraft => ({
  text: {
    title,
    goal: "Keep this matter distinct from the other private goal.",
    decisions: "Do not infer a shared Main segment from the title.",
    progress: "Not started",
    next: "Resume this matter at the current location.",
    questions: [],
  },
  sources: [],
  documentIds: [],
});

const requireSwitched = (
  receipt: {
    readonly outcome:
      | { readonly kind: "success"; readonly value: unknown }
      | { readonly kind: "error"; readonly error: unknown };
  },
  label: string,
): SegmentSwitchSuccess => {
  if (receipt.outcome.kind !== "success") {
    throw new Error(`${label}: ${JSON.stringify(receipt.outcome)}`);
  }
  const value = decodeSwitch(receipt.outcome.value);
  if (value.kind !== "switched") {
    throw new Error(`${label}: ${JSON.stringify(value)}`);
  }
  return value;
};

const prepareMatters = Effect.fn("MainMatterContinuity.prepare")(function* (
  location: ProjectId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped();
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectA}, ${projectA}, ${cwd}, '[]', '2026-12-29T00:00:00.000Z', '2026-12-29T00:00:00.000Z')
  `;
  yield* grantProject("grant-a");
  const matterA = yield* changeMatter(operatorPrincipal, {
    action: "organize",
    requestId: RequestId.make("organize-a"),
    draft: draft("Matter A"),
  });
  const matterB = yield* changeMatter(operatorPrincipal, {
    action: "organize",
    requestId: RequestId.make("organize-b"),
    draft: draft("Matter B"),
  });
  const rawDispatch = yield* makeSegmentDispatch();
  const dispatch = <K extends SegmentTestCommandTag>(envelope: CommandEnvelope<K>) =>
    rawDispatch(envelope, { principal: operatorPrincipal });
  const daily = requireSwitched(
    yield* dispatch(
      request("open-location", null, "segment.switchProject", {
        botId,
        projectId: location,
      }),
    ),
    "open daily location",
  );
  const select = (id: string, version: number, matterId: string | null) =>
    dispatch(
      request(id, version, "segment.switchProject", {
        botId,
        projectId: location,
        matterId,
      }),
    );
  const current = () => readCurrentMainBindingInTx(mainCaller.conversationId);
  return { sql, fs, cwd, dispatch, rawDispatch, daily, matterA, matterB, select, current };
});

it.effect.each([projectA, null])(
  "resumes A after B at a shared location %s and explicitly returns to daily without replacing A",
  (location) =>
    Effect.gen(function* () {
      const { sql, daily, matterA, matterB, select, current } = yield* prepareMatters(location);
      const dailyRow = yield* current();
      assert.equal(dailyRow?.matterId, null);
      const a = requireSwitched(yield* select("enter-a", 1, matterA.matterId), "enter A");
      const b = requireSwitched(yield* select("enter-b", 2, matterB.matterId), "enter B");
      const back = requireSwitched(yield* select("back-to-a", 3, matterA.matterId), "return A");
      assert.equal(back.action, "resumed");
      assert.equal(back.binding.bindingId, a.binding.bindingId);
      assert.notEqual(a.binding.bindingId, b.binding.bindingId);
      assert.equal(a.binding.matterId, matterA.matterId);
      assert.equal(b.binding.matterId, matterB.matterId);
      for (const switched of [a, b, back]) {
        assert.isFalse(switched.handoffPrepared);
        assert.isNull(switched.handoffId);
        assert.equal(switched.binding.projectId, location);
      }
      assert.equal((yield* current())?.cwd, dailyRow?.cwd);
      const returned = requireSwitched(yield* select("return-daily", 4, null), "return daily");
      assert.equal(returned.binding.bindingId, daily.binding.bindingId);
      assert.isFalse(returned.handoffPrepared);
      assert.deepEqual(
        yield* sql`
      SELECT status FROM exodus_execution_bindings WHERE binding_id = ${a.binding.bindingId}
    `,
        [{ status: "valid" }],
      );
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM exodus_handoff_evidence`, [{ n: 0 }]);
      assert.deepEqual(yield* sql`SELECT COUNT(DISTINCT cwd) AS n FROM exodus_execution_bindings`, [
        { n: 1 },
      ]);
      assert.deepEqual(
        yield* sql`SELECT COUNT(*) AS n FROM exodus_execution_bindings WHERE matter_id IS NULL`,
        [{ n: 1 }],
      );
      const undo = yield* changeMatter(operatorPrincipal, {
        action: "undo",
        requestId: RequestId.make("undo-bound-a"),
        matterId: matterA.matterId,
        expectedVersion: 1,
      }).pipe(Effect.flip);
      assert.deepEqual(undo, { _tag: "target_invalidated" });
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "starts the first projectless Main directly in a matter and requires later pointer versions",
  () =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertConversation(mainCaller.conversationId, "main", botId, null);
      const matter = yield* changeMatter(operatorPrincipal, {
        action: "organize",
        requestId: RequestId.make("first-matter"),
        draft: draft("First matter"),
      });
      const dispatch = yield* makeSegmentDispatch();
      const selected = requireSwitched(
        yield* dispatch(
          request("first-main", null, "segment.switchProject", {
            botId,
            projectId: null,
            matterId: matter.matterId,
          }),
          { principal: operatorPrincipal },
        ),
        "first Main matter",
      );
      assert.equal(selected.binding.matterId, matter.matterId);
      assert.equal(selected.binding.version, 1);
      const stale = yield* dispatch(
        request("missing-pointer-version", null, "segment.switchProject", {
          botId,
          projectId: null,
          matterId: null,
        }),
        { principal: operatorPrincipal },
      );
      assert.deepEqual(stale.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
      assert.equal(
        (yield* readCurrentMainBindingInTx(mainCaller.conversationId))?.bindingId,
        selected.binding.bindingId,
      );
    }).pipe(Effect.provide(runtime)),
);

it.effect("keeps the actual current directory when selecting a matter inside a project", () =>
  Effect.gen(function* () {
    const { fs, cwd, daily, select, matterA, current, sql } = yield* prepareMatters(projectA);
    const worktreeCwd = `${cwd}/worktree`;
    yield* fs.makeDirectory(worktreeCwd);
    yield* sql`UPDATE exodus_execution_bindings SET cwd = ${worktreeCwd}
      WHERE binding_id = ${daily.binding.bindingId}`;
    const a = requireSwitched(
      yield* select("select-at-worktree", 1, matterA.matterId),
      "worktree matter",
    );
    assert.equal(a.binding.projectId, projectA);
    assert.equal((yield* current())?.cwd, worktreeCwd);
    assert.notEqual((yield* current())?.cwd, cwd);
  }).pipe(Effect.provide(runtime)),
);

it.effect.each([projectA, null])(
  "preserves the selected matter across project changes, openNew and clean restart at %s",
  (location) =>
    Effect.gen(function* () {
      const { dispatch, select, matterA, current } = yield* prepareMatters(location);
      const first = requireSwitched(yield* select("enter-a", 1, matterA.matterId), "enter A");
      const originalCwd = (yield* current())?.cwd;
      const opened = requireSwitched(
        yield* dispatch(
          request("new-a", 2, "segment.openNew", {
            botId,
            projectId: location,
          }),
        ),
        "open new A",
      );
      assert.equal(opened.binding.matterId, matterA.matterId);
      assert.equal((yield* current())?.cwd, originalCwd);
      const elsewhere = location === null ? projectA : null;
      const left = requireSwitched(
        yield* dispatch(
          request("leave-a", 3, "segment.switchProject", {
            botId,
            projectId: elsewhere,
          }),
        ),
        "move A",
      );
      assert.equal(left.binding.matterId, matterA.matterId);
      const back = requireSwitched(
        yield* dispatch(
          request("back-a", 4, "segment.switchProject", {
            botId,
            projectId: location,
          }),
        ),
        "return A location",
      );
      assert.equal(back.binding.bindingId, opened.binding.bindingId);
      const restarted = requireSwitched(
        yield* dispatch(
          request("restart-a", 5, "segment.restart", {
            botId,
            mode: "clean",
          }),
        ),
        "restart A",
      );
      assert.equal(restarted.binding.matterId, matterA.matterId);
      assert.equal((yield* current())?.cwd, originalCwd);
      assert.isFalse(restarted.handoffPrepared);
      const restored = requireSwitched(
        yield* dispatch(
          request("restore-first-a", 6, "segment.restore", {
            botId,
            bindingId: first.binding.bindingId,
          }),
        ),
        "explicitly restore earlier A",
      );
      assert.equal(restored.binding.bindingId, first.binding.bindingId);
      const latest = requireSwitched(yield* select("latest-a", 7, matterA.matterId), "latest A");
      assert.equal(latest.binding.bindingId, restarted.binding.bindingId);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "rejects stale focus, cross-matter restore, revoked access and implicit project changes",
  () =>
    Effect.gen(function* () {
      const { dispatch, select, sql, matterA, matterB, current } = yield* prepareMatters(projectA);
      const a = requireSwitched(yield* select("enter-a", 1, matterA.matterId), "enter A");
      const b = requireSwitched(yield* select("enter-b", 2, matterB.matterId), "enter B");
      const stale = yield* select("stale-a", 2, matterA.matterId);
      assert.deepEqual(stale.outcome, {
        kind: "error",
        error: {
          _tag: "version_conflict",
          expectedVersion: 2,
          actualVersion: 3,
        },
      });
      const restore = yield* dispatch(
        request("cross-matter", 3, "segment.restore", {
          botId,
          bindingId: a.binding.bindingId,
        }),
      );
      assert.deepEqual(restore.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
      const moved = yield* dispatch(
        request("select-and-move", 3, "segment.switchProject", {
          botId,
          projectId: null,
          matterId: matterA.matterId,
        }),
      );
      assert.equal(moved.outcome.kind, "error");
      yield* revokeProject("revoke-a");
      const revoked = yield* select("revoked-a", 3, matterA.matterId);
      assert.deepEqual(revoked.outcome, { kind: "error", error: { _tag: "permission_denied" } });
      assert.equal((yield* current())?.bindingId, b.binding.bindingId);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM exodus_project_grant_requests`, [
        { n: 0 },
      ]);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "requires a verified operating human even when replaying a successful matter switch",
  () =>
    Effect.gen(function* () {
      const { rawDispatch, matterA, current } = yield* prepareMatters(null);
      const command = request("select-a", 1, "segment.switchProject", {
        botId,
        projectId: null,
        matterId: matterA.matterId,
      });
      const readOnly = verifyHumanReadPrincipal({
        ...operatorPrincipal,
        scopes: [AuthOrchestrationReadScope],
      })!;
      assert.deepEqual(yield* rawDispatch(command).pipe(Effect.flip), {
        _tag: "permission_denied",
      });
      assert.deepEqual(yield* rawDispatch(command, { principal: readOnly }).pipe(Effect.flip), {
        _tag: "permission_denied",
      });
      const admitted = yield* rawDispatch(command, { principal: operatorPrincipal });
      assert.equal(admitted.outcome.kind, "success");
      assert.deepEqual(yield* rawDispatch(command).pipe(Effect.flip), {
        _tag: "permission_denied",
      });
      assert.deepEqual(yield* rawDispatch(command, { principal: operatorPrincipal }), admitted);
      assert.equal((yield* current())?.matterId, matterA.matterId);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["missing", "paused", "completed"] as const)(
  "rejects a %s matter without changing the pointer",
  (status) =>
    Effect.gen(function* () {
      const { select, sql, daily, matterA, current } = yield* prepareMatters(null);
      if (status !== "missing") {
        yield* changeMatter(operatorPrincipal, {
          action: "status",
          requestId: RequestId.make("change-status"),
          matterId: matterA.matterId,
          expectedVersion: 1,
          status,
        });
      }
      const result = yield* select(
        "select-unavailable",
        1,
        status === "missing" ? "missing" : matterA.matterId,
      );
      assert.deepEqual(result.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
      assert.equal((yield* current())?.bindingId, daily.binding.bindingId);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM exodus_execution_bindings`, [{ n: 1 }]);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "selects the latest local segment before replay checks and never falls back to older A",
  () =>
    Effect.gen(function* () {
      const { dispatch, select, sql, matterA, matterB, current } = yield* prepareMatters(null);
      const a = requireSwitched(yield* select("first-a", 1, matterA.matterId), "first A");
      const latest = requireSwitched(
        yield* dispatch(
          request("new-a", 2, "segment.openNew", {
            botId,
            projectId: null,
          }),
        ),
        "new A",
      );
      yield* select("enter-b", 3, matterB.matterId);
      yield* sql`UPDATE exodus_execution_bindings SET status = 'invalidated', invalidation_reason = 'test'
      WHERE binding_id = ${latest.binding.bindingId}`;
      const fresh = requireSwitched(yield* select("return-a", 4, matterA.matterId), "fresh A");
      assert.equal(fresh.action, "created");
      assert.notEqual(fresh.binding.bindingId, a.binding.bindingId);
      assert.notEqual(fresh.binding.bindingId, latest.binding.bindingId);
      assert.equal((yield* current())?.matterId, matterA.matterId);
      yield* sql`UPDATE exodus_execution_bindings SET environment_id = 'remote-host'
      WHERE binding_id = ${fresh.binding.bindingId}`;
      // A local directory string does not prove that a remote binding is the same location.
      const remoteRestore = yield* dispatch(
        request("restore-remote", 5, "segment.restore", {
          botId,
          bindingId: fresh.binding.bindingId,
        }),
      );
      assert.deepEqual(remoteRestore.outcome, {
        kind: "error",
        error: { _tag: "configuration_unavailable" },
      });
      const local = yield* readMainSegmentInTx(mainCaller.conversationId, botId, {
        projectId: null,
        matterId: matterA.matterId,
      });
      assert.isUndefined(local);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each([false, true])(
  "keeps a pending project approval pinned to its matter and pointer when focus changes: %s",
  (changeFocus) =>
    Effect.gen(function* () {
      const { dispatch, select, matterA, matterB, current, sql } = yield* prepareMatters(null);
      yield* select("enter-a", 1, matterA.matterId);
      yield* revokeProject("revoke-a");
      const receipt = yield* dispatch(
        request("pending-project", 2, "segment.switchProject", {
          botId,
          projectId: projectA,
        }),
      );
      assert(receipt.outcome.kind === "success");
      const pending = decodeSwitch(receipt.outcome.value);
      assert(pending.kind === "project_grant_pending");
      assert.equal((yield* current())?.matterId, matterA.matterId);
      const beforeApproval = changeFocus
        ? requireSwitched(yield* select("enter-b", 2, matterB.matterId), "enter B")
        : undefined;
      const approve = yield* makeCommandDispatch(operatorPrincipal);
      const result = yield* approve({
        requestId: RequestId.make("approve-project"),
        command: ApproveProjectGrantRequestCommand,
        payload: { requestId: pending.request.requestId, expectedVersion: pending.request.version },
      });
      if (changeFocus) {
        assert.deepEqual(result.outcome, { kind: "error", error: { _tag: "target_invalidated" } });
        assert.equal((yield* current())?.bindingId, beforeApproval?.binding.bindingId);
        assert.equal((yield* current())?.matterId, matterB.matterId);
        assert.deepEqual(
          yield* sql`
        SELECT status FROM exodus_bot_project_grants WHERE bot_id = ${botId} AND project_id = ${projectA}
      `,
          [{ status: "revoked" }],
        );
      } else {
        assert.equal(result.outcome.kind, "success");
        assert.equal((yield* current())?.projectId, projectA);
        assert.equal((yield* current())?.matterId, matterA.matterId);
        assert.equal((yield* current())?.pointerVersion, 3);
      }
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "keeps the locked location while changing matter and denies a different work location",
  () =>
    Effect.gen(function* () {
      const { select, dispatch, matterA, current, sql } = yield* prepareMatters(null);
      const before = (yield* current())!;
      const canonical = yield* canonicalLocalWorkLocation(before.cwd);
      yield* sql`
      UPDATE exodus_work_location_policies SET locked = 1, environment_id = 'local',
        canonical_cwd = ${canonical}, version = version + 1
      WHERE conversation_id = ${mainCaller.conversationId}
    `;
      const a = requireSwitched(
        yield* select("enter-a-locked", 1, matterA.matterId),
        "select locked A",
      );
      assert.equal((yield* current())?.cwd, before.cwd);
      const changed = yield* dispatch(
        request("change-locked-location", 2, "segment.switchProject", {
          botId,
          projectId: projectA,
        }),
      );
      assert.deepEqual(changed.outcome, { kind: "error", error: { _tag: "permission_denied" } });
      assert.equal((yield* current())?.bindingId, a.binding.bindingId);
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "resolves a pinned everyday segment across granted locations without moving the pointer and rechecks revocation",
  () =>
    Effect.gen(function* () {
      const { daily, current, dispatch } = yield* prepareMatters(projectA);
      const target = yield* current();
      assert.isDefined(target);
      requireSwitched(
        yield* dispatch(
          request("leave-project", 1, "segment.switchProject", { botId, projectId: null }),
        ),
        "leave",
      );
      const source = yield* current();
      assert.isDefined(source);
      const transfer = {
        runId: RunId.make("origin"),
        requestId: RequestId.make("resume"),
        sourceBindingId: source.bindingId,
        pointerVersion: source.pointerVersion,
        targetBindingId: daily.binding.bindingId,
        targetVersion: target.version,
      };
      const resolve = (pointerVersion: EntityVersion) =>
        resolveMainSendTargetInTx(mainCaller.conversationId, botId, source, undefined, {
          ...transfer,
          pointerVersion,
        });
      const selected = yield* resolve(source.pointerVersion);
      assert.equal(selected.selectedBinding?.bindingId, target.bindingId);
      assert.isNull(selected.targetMatterId);
      assert.equal(
        (yield* resolve(target.pointerVersion).pipe(Effect.flip))._tag,
        "target_invalidated",
      );
      yield* revokeProject("revoke-target");
      assert.equal(
        (yield* resolve(source.pointerVersion).pipe(Effect.flip))._tag,
        "target_invalidated",
      );
      assert.equal((yield* current())?.bindingId, source.bindingId);
    }).pipe(Effect.provide(runtime)),
);
