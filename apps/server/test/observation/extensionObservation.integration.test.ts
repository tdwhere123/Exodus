import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ThinObservationWakeHeader } from "@exodus/contracts/observation";
import {
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  RequestId,
  Revision,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { ObservationChangeFeed, type ObservationFeedCursor } from "@exodus/observation-core/feed";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { drainAutomationFeed } from "../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../src/automation/delivery/observationExecution.ts";
import {
  AutomationGrants,
  layerAutomationGrants,
  listAutomationGrantsInTx,
} from "../../src/automation/grant/automationGrants.ts";
import {
  ObservationCrud,
  layerObservationCrud,
} from "../../src/automation/rule/observationCrudService.ts";
import * as ServerSettings from "../../src/host/settings/serverSettings.ts";
import { makeDocumentExecutor } from "../../src/observation/documentExtensions.ts";
import { getAuthorizedDocumentPackage } from "../../src/observation/documentRegistry.ts";
import * as ObservationFactSinkLive from "../../src/observation/fact-sink/ObservationFactSinkLive.ts";
import * as ObservationFeedLive from "../../src/observation/feed/ObservationFeedLive.ts";
import { openObservationSourceReader } from "../../src/observation/truth/observationSourceReader.ts";
import {
  createRuleInTx,
  createSubscriptionInTx,
  readSubscriptionInTx,
} from "../../src/observation/truth/observationStore.ts";
import * as FormalSourceCatalog from "../../src/source/catalog/FormalSourceCatalog.ts";
import { tombstoneFormalSource } from "../../src/source/reader/sourceStore.ts";
import type { StartWorkerRequest } from "../../src/work/item/workService.ts";
import {
  workspaceFileFilterDigest,
  workspaceFileSourceDefinition,
  workspaceFileTargetKey,
} from "../../src/workspace/files/observation/workspaceFileSource.ts";
import { makeWorkspaceFileWatcher } from "../../src/workspace/files/observation/workspaceFileWatch.ts";
import {
  botId,
  grantProject,
  layer as authorizationLayer,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA as projectId,
  revokeProject,
  seedMainBot,
  seedOtherBot,
} from "../access/session/Authorization.testkit.ts";
import { grantObservationWorker } from "../automation/delivery/observationWorker.testkit.ts";
import { waitForExodusCommit } from "../testkit/execution/waitForExodusCommit.testkit.ts";
import { installTitleTransform, titleSources, observeTitles } from "./extensionTitles.testkit.ts";

const runtime = Layer.mergeAll(
  layerAutomationGrants,
  layerObservationCrud,
  ObservationFactSinkLive.layer,
  ObservationFeedLive.layer,
  FormalSourceCatalog.layer,
).pipe(
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(authorizationLayer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const decodeWake = Schema.decodeUnknownSync(Schema.fromJsonString(ThinObservationWakeHeader));

it.live.each(titleSources)(
  "applies a %s extension to granted file titles and respects deletion, revocation and reinstall",
  (source) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "title-extension-" }),
      );
      const at = DateTime.formatIso(yield* DateTime.now);
      yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})`;
      yield* seedMainBot();
      yield* seedOtherBot();
      expect((yield* grantProject("grant-files")).outcome.kind).toBe("success");
      expect(
        (yield* revokeProject("deny-other-project-reader", {
          botId: otherBotId,
          expectedVersion: null,
        })).outcome.kind,
      ).toBe("success");

      const documents = yield* makeDocumentExecutor();
      const { summaryTransform, install, change } = yield* installTitleTransform(
        source,
        botId,
        documents,
      );
      expect(
        yield* getAuthorizedDocumentPackage({
          ...summaryTransform,
          botId: otherBotId,
          summary: true,
        }),
      ).toBeUndefined();

      const subscriptionId = ObservationSubscriptionId.make("files");
      const ruleId = ObservationRuleId.make("file-title");
      const config = { projectId, debounceMs: 80, respectGitignore: false };
      const { sourceKind, targetKey, filterDigest } = yield* createSubscriptionInTx({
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
      const { grantId, audience } = yield* grantObservationWorker({
        id: "grant:titles",
        botId,
        projectId,
        triggers: [sourceKind],
        allowOfflineCatchup: false,
        summaryTransform,
        sourceSelectors: [
          {
            ownerKind: "project",
            projectId,
            sourceKind,
            subscription: { subscriptionId, ruleId, targetKey, filterDigest },
          },
        ],
      });
      const rule = yield* createRuleInTx({
        ruleId,
        subscriptionId,
        executorKind: "bot_worker",
        responsibleBotId: botId,
        targetProjectId: projectId,
        workflowName: null,
        creatorKind: "user",
        grantId,
        grantRevision: Revision.make(1),
        action: {
          schemaVersion: 1,
          executorKind: "bot_worker",
          subject: "Inspect changes",
          params: {},
          toolIds: [],
          audience,
        },
        pendingProposal: null,
        resumeAfterSequence: null,
        coalesceWindowMs: 0,
        offlineCatchupEnabled: false,
        maxWakesPerWindow: 10,
        quotaWindowMs: 60_000,
        status: "active",
        createdAt: at,
        updatedAt: at,
      });
      const watcher = makeWorkspaceFileWatcher();
      yield* Effect.addFinalizer(() => watcher.stop(subscriptionId).pipe(Effect.orDie));
      const saved = yield* readSubscriptionInTx(subscriptionId);
      if (!saved) throw new Error("Missing subscription");
      yield* watcher.start(saved, {
        readBaselineState: ObservationFeedLive.readObservationLedgerBaselineState,
        readCursor: ObservationFeedLive.readObservationLedgerCursor,
        readSubscription: readSubscriptionInTx,
      });
      const feed = yield* ObservationChangeFeed;
      const read = (after: ObservationFeedCursor | null) =>
        feed.readAfter(
          { consumer: "awareness", consumerId: "titles", subscriptionId },
          after,
          PositiveInt.make(64),
        );
      const write = Effect.fn("ExtensionObservation.write")(function* (
        name: string,
        after: ObservationFeedCursor | null,
      ) {
        yield* fs.writeFileString(path.join(root, name), "private-body");
        const page = yield* waitForExodusCommit(
          read(after),
          (value) => value.facts.length > 0,
          "8 seconds",
        );
        expect(page.facts).toHaveLength(1);
        const [fact] = page.facts;
        if (!fact || !page.nextCursor) throw new Error("Missing incremental fact");
        expect(fact.summary).toContain(name);
        yield* drainAutomationFeed();
        return {
          fact,
          cursor: page.nextCursor,
          request: {
            sourceRef: fact.sourceRef.sourceId,
            revision: fact.sourceRef.revision,
            cursor: null,
            limit: 512,
          },
        };
      });

      // Exercise the production claim inside its transaction, stopping before a model is launched.
      const calls: StartWorkerRequest[] = [];
      const results = yield* observeTitles(documents);
      const execution = makeObservationExecution({
        documents,
        work: {
          startWorker: (request, actor) =>
            Effect.gen(function* () {
              if (actor.kind !== "automation")
                return yield* Effect.die("Expected automation actor");
              calls.push(request);
              yield* sql
                .withTransaction(actor.authorize(WorkAttemptId.make("attempt:titles")))
                .pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie);
              return yield* Effect.fail({ _tag: "configuration_unavailable" } as const);
            }),
        },
      });
      const reader = yield* openObservationSourceReader(mainCaller);
      const other = yield* openObservationSourceReader(otherCaller);
      const first = yield* write(path.sep === "\\" ? "MiXeD.md" : "**MiXeD**.md", null);
      expect((yield* reader.read(first.request)).kind).toBe("page");
      expect((yield* other.read(first.request)).kind).toBe("unauthorized");
      yield* execution.drain();
      expect(calls).toHaveLength(1);
      const [call] = calls;
      if (!call) throw new Error("Missing authorized automation request");
      const { payload } = call;
      expect(payload).toMatchObject({
        responsibleBotId: botId,
        explicitSources: [first.fact.sourceRef],
        allowedToolIds: [],
      });
      const title = first.fact.summary;
      expect(results).toEqual([
        {
          digest: summaryTransform.digest,
          input: title,
          output: decodeWake(payload.prompt).summaryTitle,
        },
      ]);
      expect(decodeWake(payload.prompt).summaryTitle).toBe(
        source === "bundled"
          ? title.replaceAll("**", "")
          : source === "registry"
            ? title.toUpperCase()
            : title.toLowerCase(),
      );
      expect(payload.prompt).not.toContain("private-body");

      const second = yield* write("removed.md", first.cursor);
      const { page } = yield* FormalSourceCatalog.FormalSourceCatalog;
      const scope = { kind: "project", projectId } as const;
      const before = yield* page(scope, null, 64);
      expect(before.entries).toContainEqual(
        expect.objectContaining({ ...second.fact.sourceRef, kind: "upsert" }),
      );
      expect(
        yield* tombstoneFormalSource({
          ...second.fact.sourceRef,
          deletedAt: DateTime.formatIso(yield* DateTime.now),
        }),
      ).toBe(true);
      const deletion = yield* page(scope, before.nextCursor, 64);
      expect(deletion.entries).toMatchObject([{ ...second.fact.sourceRef, kind: "tombstone" }]);
      expect((yield* page(scope, deletion.nextCursor, 64)).entries).toEqual([]);
      expect((yield* reader.read(second.request)).kind).toBe("deleted");
      expect((yield* read(null)).facts).toEqual([first.fact]);
      yield* execution.drain();
      expect(calls).toHaveLength(1);

      const third = yield* write("revoked.md", second.cursor);
      yield* change("revoke");
      expect((yield* reader.read(third.request)).kind).toBe("page");
      yield* execution.drain();
      expect(calls).toHaveLength(1);
      yield* change("uninstall");
      expect(yield* install()).toMatchObject({
        installedDigest: summaryTransform.digest,
        enabled: false,
        botIds: [],
      });
      yield* change("enable");
      const restored = yield* change("grant");
      expect(
        yield* getAuthorizedDocumentPackage({ ...summaryTransform, botId, summary: true }),
      ).toBeUndefined();
      expect((yield* read(third.cursor)).facts).toEqual([]);
      yield* drainAutomationFeed();
      yield* execution.drain();
      expect(calls).toHaveLength(1);
      expect(
        yield* sql`SELECT status, reason FROM exodus_observation_deliveries
          WHERE rule_id=${ruleId} ORDER BY status, reason`,
      ).toEqual([
        { status: "admitted", reason: null },
        { status: "denied_auth", reason: "The authorized summary extension is unavailable" },
        { status: "denied_auth", reason: "The occurrence has no live authorized source revision" },
      ]);
      const crud = yield* ObservationCrud;
      const rebind = (key: string, revision?: number) =>
        crud.dispatchCommand({
          command: "automation.rule.update",
          requestId: RequestId.make(key),
          expectedVersion: rule.version,
          payload: {
            subscriptionId,
            ruleId,
            grantId,
            ...(revision !== undefined && { expectedGrantRevision: Revision.make(revision) }),
          },
        });
      const denied = { kind: "error", error: { _tag: "target_invalidated" } };
      expect((yield* rebind("expired", 1)).outcome).toMatchObject(denied);
      const [previous] = yield* listAutomationGrantsInTx(botId, projectId);
      if (!previous) throw new Error("Expected original grant");
      const renewal = yield* (yield* AutomationGrants).dispatchCommand({
        command: "automation.putGrant",
        requestId: RequestId.make("renew-title"),
        expectedVersion: previous.revision,
        payload: {
          grantId,
          botId,
          projectId,
          ceiling: {
            ...previous.ceiling,
            summaryTransform: { ...summaryTransform, revision: restored.revision },
          },
        },
      });
      expect(renewal.outcome.kind).toBe("success");
      expect((yield* rebind("unconfirmed")).outcome).toMatchObject(denied);
      expect((yield* rebind("stale", 1)).outcome).toMatchObject(denied);
      const bound = yield* rebind("rebind-title", 2);
      expect(bound.outcome).toMatchObject({
        kind: "success",
        value: {
          rule: { grantRevision: 2, status: "active" },
          approvalRequired: false,
        },
      });
      expect((yield* rebind("rebind-title", 2)).outcome).toEqual(bound.outcome);
      yield* write("rebound.md", third.cursor);
      yield* execution.drain();
      expect(calls).toHaveLength(2);
      expect((yield* revokeProject("revoke-files")).outcome.kind).toBe("success");
      expect((yield* reader.read(first.request)).kind).toBe("unauthorized");
    }).pipe(Effect.provide(runtime)),
);
