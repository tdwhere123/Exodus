import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ObservationSubscriptionId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ObservationFactSink } from "@exodus/observation-core/sink";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { hostPerceptionSourceDefinition } from "../../src/host/perception/hostTransitionCollector.ts";
import {
  mountObservationCollectors,
  selectObservationCollector,
  type PollObservationCollector,
  type PushObservationCollector,
} from "../../src/observation/collectorDriverRegistry.ts";
import * as ObservationFactSinkLive from "../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../src/observation/feed/ObservationFeedLive.ts";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
} from "../../src/workspace/files/observation/workspaceFileSource.ts";
import { makeWorkspaceFileWatcher } from "../../src/workspace/files/observation/workspaceFileWatch.ts";

const fileLedger = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const alternative: PushObservationCollector = {
  lifecycle: "push",
  definition: workspaceFileSourceDefinition,
  start: () => Effect.die("unexpected replacement"),
  stop: () => Effect.die("unexpected release"),
};

it.live("mounts a saved subscription and releases the receipt owner's handle in either order", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "collector-owner-" }),
    );
    const projectId = ProjectId.make("files");
    const subscriptionId = ObservationSubscriptionId.make("saved-files");
    const at = "2026-12-05T07:00:00.000Z";
    yield* sql`INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})`;
    yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: workspaceFileSourceDefinition.kind,
      targetKey: workspaceFileTargetKey({ projectId }),
      credentialScopeKey: "host-local",
      filterDigest: workspaceFileFilterDigest({ projectId }),
      ownerKind: "project",
      ownerId: projectId,
      projectId,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      createdAt: at,
      updatedAt: at,
    });
    const second = { ...alternative };
    for (const contributions of [
      [alternative, second],
      [second, alternative],
    ]) {
      const watch = makeWorkspaceFileWatcher();
      const workspaceFiles: PushObservationCollector<SqlClient.SqlClient | ObservationFactSink> = {
        lifecycle: "push",
        definition: workspaceFileSourceDefinition,
        start: (subscription) =>
          watch
            .start(subscription, {
              readBaselineState: ObservationFeedLive.readObservationLedgerBaselineState,
              readCursor: ObservationFeedLive.readObservationLedgerCursor,
              readSubscription: readSubscriptionInTx,
            })
            .pipe(Effect.orDie),
        stop: (id) => watch.stop(id).pipe(Effect.orDie),
      };
      const { mounted } = mountObservationCollectors({
        workspaceFiles,
        contributions,
        builtinPolls: [],
      });
      const saved = yield* readSubscriptionInTx(subscriptionId);
      if (!saved) throw new Error("Expected saved subscription");
      const driver = selectObservationCollector(saved.sourceKind, mounted);
      if (driver?.lifecycle !== "push") throw new Error("Expected the file watcher");
      yield* Effect.acquireUseRelease(
        driver.start(saved),
        () =>
          Effect.gen(function* () {
            expect(watch.readReceipt(subscriptionId, saved.version)?.state).toBe("watching");
            expect(watch.handleCount()).toBe(1);
            expect(
              yield* ObservationFeedLive.readObservationLedgerCursor(subscriptionId),
            ).not.toBeNull();
          }),
        () => driver.stop(subscriptionId).pipe(Effect.orDie),
      );
      expect(watch.handleCount()).toBe(0);
      expect(watch.readReceipt(subscriptionId, saved.version)).toBeUndefined();
    }
  }).pipe(Effect.provide(fileLedger)),
);

it("allows a unique override but isolates conflicting collector kinds including legacy aliases", () => {
  const builtin: PollObservationCollector = {
    lifecycle: "poll",
    definition: hostPerceptionSourceDefinition,
    intervalMs: () => 1,
    pace: "due",
    collect: () => Effect.void,
  };
  const override = { ...alternative, definition: hostPerceptionSourceDefinition };
  const mount = (contributions: PushObservationCollector[]) =>
    mountObservationCollectors({
      builtinPolls: [builtin],
      contributions,
      workspaceFiles: alternative,
    });
  expect(selectObservationCollector("host_perception", mount([]).mounted)).toBe(builtin);
  expect(selectObservationCollector("host_perception", mount([override]).mounted)).toBe(override);
  const other = { ...override };
  for (const order of [
    [override, other],
    [other, override],
  ]) {
    const { mounted, ambiguous } = mount(order);
    expect(ambiguous).toEqual([hostPerceptionSourceDefinition.kind]);
    expect(selectObservationCollector("host_perception", mounted)).toBeUndefined();
    expect(selectObservationCollector(workspaceFileSourceDefinition.kind, mounted)).toBe(
      alternative,
    );
  }
});
