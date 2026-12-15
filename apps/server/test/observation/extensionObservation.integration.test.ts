import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import {
  type DocumentExtensionRequest,
  ThinObservationWakeHeader,
} from "@exodus/contracts/observation";
import {
  ObservationRuleId,
  ObservationSubscriptionId,
  PositiveInt,
  Revision,
  WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { buildDocumentPackage } from "@exodus/observation-core/documentPackage";
import { ObservationChangeFeed, type ObservationFeedCursor } from "@exodus/observation-core/feed";
import { layerFromDefinitions } from "@exodus/observation-core/source";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import { drainAutomationFeed } from "../../src/automation/delivery/automationFeedConsumer.ts";
import { makeObservationExecution } from "../../src/automation/delivery/observationExecution.ts";
import { layerAutomationGrants } from "../../src/automation/grant/automationGrants.ts";
import * as ServerSettings from "../../src/host/settings/serverSettings.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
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
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";

const runtime = Layer.mergeAll(
  layerAutomationGrants,
  ObservationFactSinkLive.layer,
  ObservationFeedLive.layer,
  FormalSourceCatalog.layer,
).pipe(
  Layer.provide(layerFromDefinitions([workspaceFileSourceDefinition])),
  Layer.provideMerge(authorizationLayer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);
const owner = verifyHumanOperatePrincipal({
  sessionId: "extension-owner",
  subject: "owner",
  scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
});
const decodeWake = Schema.decodeUnknownSync(Schema.fromJsonString(ThinObservationWakeHeader));

it.live.each(["bundled", "registry", "personal"] as const)(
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
      yield* sql`INSERT INTO projection_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES (${projectId}, 'Files', ${root}, '[]', ${at}, ${at})`;
      yield* seedMainBot();
      yield* seedOtherBot();
      expect((yield* grantProject("grant-files")).outcome.kind).toBe("success");

      const documents = yield* makeDocumentExecutor();
      const id =
        source === "bundled"
          ? "exodus.markdown"
          : source === "registry"
            ? "studio.upper"
            : "bot.lower";
      let catalogConfig = yield* ConfigProvider.ConfigProvider;
      const manage = (request: DocumentExtensionRequest) =>
        manageDocumentExtensions(owner, request, documents).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, catalogConfig),
        );
      let revision = 0;
      const catalog = Effect.fn("ExtensionObservation.catalog")(function* (
        request: DocumentExtensionRequest,
      ) {
        const result = yield* manage(request);
        if (result.kind !== "catalog") throw new Error(JSON.stringify(result));
        const state = result.extensions.find((entry) => entry.id === id);
        if (!state) throw new Error("Missing extension");
        revision = state.revision;
        return state;
      });
      let digest: string;
      const acceptance = {
        acceptSummary: true,
        ...(source === "bundled" ? { acceptPreview: true as const } : {}),
      } as const;
      if (source === "bundled") {
        const state = yield* catalog({ action: "list" });
        const release = state.releases.find((entry) => entry.version === "1.2.0");
        if (!release) throw new Error("Missing bundled release");
        digest = release.digest;
      } else {
        const pkg = {
          manifest: {
            apiVersion: 1,
            id,
            version: "1.0.0",
            provides: { name: id, major: 1 },
            input: "document",
          },
          title: "Change title case",
          permissions: ["selection", "observationSummary"],
          program: {
            apiVersion: 1,
            steps: [{ op: source === "registry" ? "uppercase" : "lowercase" }],
          },
          tests: [{ input: "Hello", expected: source === "registry" ? "HELLO" : "hello" }],
        } as const;
        if (source === "registry") {
          const publisher = yield* startExtensionPublisher([pkg]);
          catalogConfig = publisher.config;
          const state = yield* catalog({ action: "discover" });
          const release = state.releases.find((entry) => entry.version === pkg.manifest.version);
          if (!release) throw new Error("Missing registry release");
          expect(release.source).toBe("registry");
          digest = release.digest;
        } else {
          const json = buildDocumentPackage(pkg);
          const trial = yield* manage({ action: "inspect", json });
          if (trial.kind !== "trial" || !trial.passed)
            throw new Error("Expected a passing package");
          digest = trial.digest;
          yield* catalog({
            action: "installLocal",
            id,
            json,
            digest,
            expectedRevision: revision,
            ...acceptance,
          });
        }
      }
      const install = () =>
        catalog({ action: "install", id, digest, expectedRevision: revision, ...acceptance });
      if (source !== "personal") yield* install();
      const enabled = yield* catalog({ action: "enable", id, expectedRevision: revision });
      expect(enabled.releases.find((release) => release.digest === digest)).toMatchObject({
        source,
        summary: true,
      });
      expect(
        yield* getAuthorizedDocumentPackage({ id, digest, revision, botId, summary: true }),
      ).toBeUndefined();
      yield* catalog({ action: "grant", id, botId, expectedRevision: revision });
      const summaryTransform = { id, digest, revision };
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
      yield* createRuleInTx({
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
      yield* catalog({ action: "revoke", id, botId, expectedRevision: revision });
      expect((yield* reader.read(third.request)).kind).toBe("page");
      yield* execution.drain();
      expect(calls).toHaveLength(1);
      yield* catalog({ action: "uninstall", id, expectedRevision: revision });
      expect(yield* install()).toMatchObject({
        installedDigest: digest,
        enabled: false,
        botIds: [],
      });
      yield* catalog({ action: "enable", id, expectedRevision: revision });
      yield* catalog({ action: "grant", id, botId, expectedRevision: revision });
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
      expect((yield* revokeProject("revoke-files")).outcome.kind).toBe("success");
      expect((yield* reader.read(first.request)).kind).toBe("unauthorized");
    }).pipe(Effect.provide(runtime)),
);
