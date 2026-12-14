import * as NodeModule from "node:module";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import {
  ObservationInstant,
  WorkspaceFileWatchStatusResponse,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import {
  AuthorizedExodusQueryRpcGroup,
  EXODUS_OBSERVATION_QUERY_METHODS as methods,
} from "@exodus/contracts/protocol/rpc";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as RpcTest from "effect/rpc/RpcTest";
import type * as RpcGroup from "effect/rpc/RpcGroup";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as RpcAuthorization from "../../../../src/access/session/RpcAuthorization.ts";
import { ObservationQuery } from "../../../../src/observation/awareness/observationQuery.ts";
import { readWorkspaceFileWatchStatus } from "../../../../src/observation/awareness/workspaceFileWatchStatus.ts";
import * as ObservationFactSinkLive from "../../../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../../../src/observation/feed/ObservationFeedLive.ts";
import {
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../../../src/observation/truth/observationStore.ts";
import * as OrchestrationEventStore from "../../../../src/platform/sqlite/OrchestrationEventStore.ts";
import * as Sqlite from "../../../../src/platform/sqlite/Sqlite.ts";
import { makeObservationQueryHandlers } from "../../../../src/transport/ws/handlers/observationQueryHandlers.ts";
import { previewWorkspaceFileWatch } from "../../../../src/workspace/files/observation/workspaceFilePreview.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
} from "../../../../src/workspace/files/observation/workspaceFileSource.ts";
import {
  makeWorkspaceFileWatcher,
  WorkspaceFileWatchReadout,
} from "../../../../src/workspace/files/observation/workspaceFileWatch.ts";
import { waitForExodusCommit } from "../../../testkit/execution/waitForExodusCommit.testkit.ts";

const at = ObservationInstant.make("2026-12-05T07:00:00.000Z");
const isWatchStatus = Schema.is(WorkspaceFileWatchStatusResponse);
const layer = Layer.merge(ObservationFactSinkLive.layer, ObservationFeedLive.layer).pipe(
  Layer.provideMerge(OrchestrationEventStore.layer),
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const reads = {
  readBaselineState: ObservationFeedLive.readObservationLedgerBaselineState,
  readCursor: ObservationFeedLive.readObservationLedgerCursor,
  readSubscription: readSubscriptionInTx,
};
const setup = Effect.fn("WorkspaceFileWatchControlsTest.setup")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "exodus-file-controls-" }),
  );
  const projectId = ProjectId.make("file-controls-" + name);
  const subscriptionId = ObservationSubscriptionId.make("file-controls-" + name);
  yield* sql`
    INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})
  `;
  const seed = Effect.fn("WorkspaceFileWatchControlsTest.seed")(function* (directory?: string) {
    const config = {
      projectId,
      ...(directory === undefined ? {} : { directory }),
      respectGitignore: false,
      debounceMs: 80,
    };
    return yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: workspaceFileSourceDefinition.kind,
      targetKey: workspaceFileTargetKey(config),
      credentialScopeKey: "host-local",
      filterDigest: workspaceFileFilterDigest(config),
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
  });
  return { fs, path, sql, root, projectId, subscriptionId, seed };
});

it.live(
  "only checks one managed path and ignore rules, without opening the candidate or writing",
  () =>
    Effect.gen(function* () {
      const { fs, path, sql, root, projectId } = yield* setup("preview");
      const outside = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "exodus-file-controls-outside-" }),
      );
      const corpus = path.join(root, "notes");
      const candidate = path.join(corpus, "sample.txt");
      yield* fs.makeDirectory(corpus);
      yield* fs.writeFileString(candidate, "must not be opened");
      yield* fs.writeFileString(path.join(corpus, "blocked.txt"), "ignored");
      yield* fs.writeFileString(path.join(corpus, "exclude.txt"), "excluded");
      yield* fs.writeFileString(path.join(corpus, "other.log"), "not included");
      yield* fs.writeFileString(path.join(root, ".gitignore"), "blocked.txt\n");
      yield* fs.writeFileString(path.join(corpus, ".ignore"), "# optional nested rule\n");
      yield* fs.symlink(outside, path.join(root, "link"));
      const require = NodeModule.createRequire(import.meta.url);
      const nodeFs = require("node:fs") as typeof import("node:fs");
      const nodePromises = require("node:fs/promises") as typeof import("node:fs/promises");
      const open = vi.spyOn(nodePromises, "open");
      const listing = vi.spyOn(nodePromises, "readdir");
      const nativeWatch = vi.spyOn(nodeFs, "watch");
      NodeModule.syncBuiltinESMExports();
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          open.mockRestore();
          listing.mockRestore();
          nativeWatch.mockRestore();
          NodeModule.syncBuiltinESMExports();
        }),
      );
      const config = { projectId, includeGlobs: ["*.txt"], excludeGlobs: ["exclude.txt"] };
      const preview = (relativePath: string, directory?: string) =>
        previewWorkspaceFileWatch({
          config: { ...config, ...(directory === undefined ? {} : { directory }) },
          relativePath,
        });
      expect(yield* preview("notes/sample.txt")).toEqual({ verdict: "matches" });
      expect(yield* preview("notes/blocked.txt")).toEqual({ verdict: "ignored" });
      expect(yield* preview("notes/exclude.txt")).toEqual({ verdict: "excluded" });
      expect(yield* preview("notes/other.log")).toEqual({ verdict: "not_included" });
      expect(yield* preview("notes/missing.txt")).toEqual({ verdict: "path_unavailable" });
      expect(yield* preview("../outside.txt")).toEqual({ verdict: "not_authorized" });
      expect(yield* preview("sample.txt", "/")).toEqual({ verdict: "not_authorized" });
      expect(yield* preview("sample.txt", outside)).toEqual({ verdict: "not_authorized" });
      expect(yield* preview("sample.txt", path.join(outside, "missing"))).toEqual({
        verdict: "not_authorized",
      });
      expect(yield* preview("sample.txt", path.join(root, "link"))).toEqual({
        verdict: "not_authorized",
      });
      expect(yield* preview("link/sample.txt")).toEqual({ verdict: "not_authorized" });
      yield* fs.remove(path.join(corpus, ".ignore"));
      yield* fs.symlink(candidate, path.join(corpus, ".ignore"));
      expect(yield* preview("notes/sample.txt")).toEqual({ verdict: "policy_unavailable" });
      expect(open.mock.calls.some(([opened]) => String(opened).endsWith("sample.txt"))).toBe(false);
      expect(listing).not.toHaveBeenCalled();
      expect(nativeWatch).not.toHaveBeenCalled();
      expect(yield* sql`SELECT 1 FROM exodus_observation_subscriptions`).toEqual([]);
      expect(yield* sql`SELECT 1 FROM exodus_observation_cursors`).toEqual([]);
      expect(yield* sql`SELECT 1 FROM exodus_observation_events`).toEqual([]);
      expect(yield* sql`SELECT 1 FROM exodus_observation_deliveries`).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.live(
  "keeps receipts within current revision and Host; a restart does not reuse a cursor as a mount",
  () =>
    Effect.gen(function* () {
      const { fs, path, sql, root, subscriptionId, seed } = yield* setup("revision");
      const old = yield* seed();
      const watch = makeWorkspaceFileWatcher();
      const otherHost = makeWorkspaceFileWatcher();
      yield* Effect.addFinalizer(() => watch.stop(subscriptionId));
      const read = readWorkspaceFileWatchStatus({ subscriptionId }, watch);
      const assertPhase = (
        state: WorkspaceFileWatchStatusResponse["state"],
        version: number,
        mount: WorkspaceFileWatchStatusResponse["mount"] = null,
      ) =>
        Effect.map(read, (value) => {
          expect(isWatchStatus(value)).toBe(true);
          expect(value).toMatchObject({
            subscriptionVersion: EntityVersion.make(version),
            state,
            mount,
          });
        });
      yield* assertPhase("waiting", 1);

      const entered = yield* Deferred.make<void>();
      const proceed = yield* Deferred.make<void>();
      const late = yield* watch
        .start(old, {
          ...reads,
          readBaselineState: (id) =>
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(proceed)),
              Effect.andThen(reads.readBaselineState(id)),
            ),
        })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(entered);
      // Stand in for a concurrent committed revision while one native start is still in flight.
      yield* sql`UPDATE exodus_observation_subscriptions SET version = 2 WHERE subscription_id = ${subscriptionId}`;
      yield* assertPhase("waiting", 2);
      yield* Deferred.succeed(proceed, undefined);
      yield* Fiber.join(late);
      expect(watch.readReceipt(subscriptionId, old.version)).toBeUndefined();
      yield* assertPhase("waiting", 2);

      const fresh = yield* readSubscriptionInTx(subscriptionId).pipe(Effect.orDie);
      if (!fresh) return yield* Effect.die("fixture missing");
      yield* watch.start(fresh, reads);
      yield* assertPhase("watching", 2, "recursive");
      expect((yield* read).coverage?.coverageMode).toBe("latest_snapshot");
      expect(yield* readWorkspaceFileWatchStatus({ subscriptionId }, otherHost)).toMatchObject({
        subscriptionVersion: 2,
        state: "waiting",
        coverage: null,
        mount: null,
      });

      yield* fs.writeFileString(path.join(root, "observed.txt"), "real local change");
      yield* waitForExodusCommit(
        read,
        (status) => status.coverage?.coverageMode === "push_stream",
        "8 seconds",
      );
      yield* sql`UPDATE exodus_observation_subscriptions SET status = 'paused', version = 3 WHERE subscription_id = ${subscriptionId}`;
      yield* assertPhase("paused", 3);
      yield* watch.stop(subscriptionId);
      yield* sql`UPDATE exodus_observation_subscriptions SET status = 'active', version = 4 WHERE subscription_id = ${subscriptionId}`;
      yield* assertPhase("waiting", 4);
      expect((yield* read).coverage).toBeNull();
    }).pipe(Effect.provide(layer)),
);

it.live("does not present an invalid managed directory as an installed watcher", () =>
  Effect.gen(function* () {
    const { path, root, subscriptionId, seed } = yield* setup("not-installed");
    const invalid = yield* seed(path.join(root, "gone"));
    const watch = makeWorkspaceFileWatcher();
    const error = yield* watch.start(invalid, reads).pipe(Effect.flip);
    expect(error).toMatchObject({
      _tag: "WorkspaceFileWatchRejected",
      reason: "directory_unavailable",
    });
    expect(yield* readWorkspaceFileWatchStatus({ subscriptionId }, watch)).toEqual({
      subscriptionVersion: invalid.version,
      state: "failed",
      mount: null,
      failure: "directory_unavailable",
      coverage: null,
    });
  }).pipe(Effect.provide(layer)),
);

it.live(
  "reports a failed native mount even when a successful baseline already produced coverage",
  () =>
    Effect.gen(function* () {
      const { subscriptionId, seed } = yield* setup("native-unavailable");
      const sub = yield* seed();
      const require = NodeModule.createRequire(import.meta.url);
      const nodeFs = require("node:fs") as typeof import("node:fs");
      const nativeWatch = vi.spyOn(nodeFs, "watch").mockImplementation(() => {
        throw new Error("fixture native watch unavailable");
      });
      NodeModule.syncBuiltinESMExports();
      const watch = makeWorkspaceFileWatcher();
      yield* Effect.addFinalizer(() =>
        watch.stop(subscriptionId).pipe(
          Effect.andThen(
            Effect.sync(() => {
              nativeWatch.mockRestore();
              NodeModule.syncBuiltinESMExports();
            }),
          ),
        ),
      );
      yield* watch.start(sub, reads);
      expect(nativeWatch).toHaveBeenCalledTimes(2);
      expect(yield* readWorkspaceFileWatchStatus({ subscriptionId }, watch)).toMatchObject({
        subscriptionVersion: 1,
        state: "failed",
        mount: null,
        failure: "watch_unavailable",
        coverage: {
          coverageMode: "latest_snapshot",
          historyGap: { reason: "recursive watch unavailable" },
        },
      });
    }).pipe(Effect.provide(layer)),
);

it.live("does not borrow a second project's root for a project-bound subscription", () =>
  Effect.gen(function* () {
    const { sql, root, projectId, subscriptionId } = yield* setup("project-bound");
    const other = yield* setup("unrelated-project");
    expect(other.root).not.toBe(root);
    const config = { directory: other.root, respectGitignore: false, debounceMs: 80 };
    const sub = yield* createSubscriptionInTx({
      subscriptionId,
      sourceKind: workspaceFileSourceDefinition.kind,
      targetKey: workspaceFileTargetKey(config),
      credentialScopeKey: "host-local",
      filterDigest: workspaceFileFilterDigest(config),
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
    const watch = makeWorkspaceFileWatcher();
    const result = yield* watch.start(sub, reads).pipe(Effect.flip);
    expect(result).toMatchObject({ _tag: "WorkspaceFileWatchRejected", reason: "not_authorized" });
    expect(
      yield* sql`SELECT 1 FROM exodus_observation_cursors WHERE subscription_id = ${subscriptionId}`,
    ).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

const tested = [methods.workspaceFilePreview, methods.workspaceFileStatus] as const;
const group = AuthorizedExodusQueryRpcGroup.omit(
  ...[...AuthorizedExodusQueryRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      RpcGroup.Rpcs<typeof AuthorizedExodusQueryRpcGroup>["_tag"],
      (typeof tested)[number]
    > => !(tested as ReadonlyArray<string>).includes(tag),
  ),
);

it.live("binds the public read-only RPCs to this Host and requires the equivalent read scope", () =>
  Effect.gen(function* () {
    const { fs, path, root, projectId, subscriptionId, seed } = yield* setup("rpc");
    yield* seed();
    yield* fs.writeFileString(path.join(root, "sample.txt"), "not returned");
    const watch = makeWorkspaceFileWatcher();
    const handlers = yield* makeObservationQueryHandlers({ _tag: "internal_fault" }).pipe(
      Effect.provide(Layer.mock(ObservationQuery)({})),
      Effect.provideService(WorkspaceFileWatchReadout, watch),
    );
    const fixture = group.toLayer({
      [methods.workspaceFilePreview]: handlers[methods.workspaceFilePreview],
      [methods.workspaceFileStatus]: handlers[methods.workspaceFileStatus],
    });
    const preview = { config: { projectId }, relativePath: "sample.txt" } as const;
    const observationOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(fixture, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    expect(
      yield* observationOnly[methods.workspaceFilePreview](preview).pipe(Effect.flip),
    ).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthFilesystemReadScope,
    });
    expect(yield* observationOnly[methods.workspaceFileStatus]({ subscriptionId })).toMatchObject({
      subscriptionVersion: 1,
      state: "waiting",
      mount: null,
    });

    const filesystemOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(fixture, RpcAuthorization.layer([AuthFilesystemReadScope]))),
    );
    expect(yield* filesystemOnly[methods.workspaceFilePreview](preview)).toEqual({
      verdict: "matches",
    });
    expect(
      yield* filesystemOnly[methods.workspaceFileStatus]({ subscriptionId }).pipe(Effect.flip),
    ).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthOrchestrationReadScope,
    });
  }).pipe(Effect.provide(layer)),
);
