import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  SegmentSwitchResult,
  type SegmentCommand,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { EntityVersion, RequestId, type ProjectId } from "@exodus/contracts/protocol/identity";
import type { MatterDraft } from "@exodus/contracts/work";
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
} from "../../access/session/Authorization.testkit.ts";
import { makeSegmentDispatch } from "../../../src/conversation/segment/segmentService.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";

/**
 * Characterization of today's Main continuation, not the D09/D10 target.
 *
 * e8a586500 records that resume should key on matter and work location. The
 * current entry is `segment.switchProject` (`botId` + `projectId` only), which
 * calls `readMainSegmentInTx` for the latest valid `bot_main` row at that
 * project. Two existing matters for one Bot at one location therefore cannot
 * be restored separately. `segment.openNew` is only a way to obtain a second
 * same-location segment; it is not a matter switch. Replace these cases when
 * matter-keyed resume exists. `main.test.ts` does not export its send/runtime
 * layer; this file reuses Authorization.testkit and the production segment
 * dispatch instead of copying that fixture.
 */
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

it.effect.each(["granted project", "projectless Main"] as const)(
  "cannot separately resume two matters at a shared %s through segment.switchProject",
  (kind) =>
    Effect.gen(function* () {
      const location = kind === "granted project" ? projectA : null;
      const elsewhere: ProjectId | null = kind === "granted project" ? null : projectA;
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
      assert.notEqual(matterA.matterId, matterB.matterId);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM exodus_matters`, [{ n: 2 }]);

      const dispatch = yield* makeSegmentDispatch();
      const first = requireSwitched(
        yield* dispatch(
          request("open-location", null, "segment.switchProject", { botId, projectId: location }),
        ),
        "open location",
      );
      assert.equal(first.action, "created");
      assert.equal(first.binding.projectId, location);
      // A second same-location segment is possible only via openNew/restart today.
      const second = requireSwitched(
        yield* dispatch(
          request("second-session", first.binding.version, "segment.openNew", {
            botId,
            projectId: location,
          }),
        ),
        "second same-location segment",
      );
      assert.equal(second.action, "created");
      assert.equal(second.binding.projectId, location);
      assert.notEqual(second.binding.bindingId, first.binding.bindingId);

      const left = requireSwitched(
        yield* dispatch(
          request("leave", second.binding.version, "segment.switchProject", {
            botId,
            projectId: elsewhere,
          }),
        ),
        "leave location",
      );
      const resumed = requireSwitched(
        yield* dispatch(
          request("resume-location", left.binding.version, "segment.switchProject", {
            botId,
            projectId: location,
          }),
        ),
        "resume location without a matter parameter",
      );
      assert.equal(resumed.action, "resumed");
      assert.equal(resumed.binding.bindingId, second.binding.bindingId);
      assert.notEqual(resumed.binding.bindingId, first.binding.bindingId);
      assert.deepEqual(
        yield* sql`
          SELECT binding_id FROM exodus_current_bindings
          WHERE conversation_id = ${mainCaller.conversationId}
        `,
        [{ binding_id: second.binding.bindingId }],
      );

      const restored = requireSwitched(
        yield* dispatch(
          request("restore-first", resumed.binding.version, "segment.restore", {
            botId,
            bindingId: first.binding.bindingId,
          }),
        ),
        "explicit binding restore of the earlier segment",
      );
      assert.equal(restored.action, "restored");
      assert.equal(restored.binding.bindingId, first.binding.bindingId);
      const afterRestore = requireSwitched(
        yield* dispatch(
          request("resume-after-restore", restored.binding.version, "segment.switchProject", {
            botId,
            projectId: location,
          }),
        ),
        "switchProject after restoring the earlier segment",
      );
      assert.equal(afterRestore.action, "resumed");
      assert.equal(afterRestore.binding.bindingId, second.binding.bindingId);
      assert.deepEqual(yield* sql`SELECT COUNT(*) AS n FROM exodus_matters`, [{ n: 2 }]);
    }).pipe(Effect.provide(runtime)),
);
