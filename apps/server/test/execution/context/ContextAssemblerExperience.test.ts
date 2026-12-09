import { assert, it } from "@effect/vitest";
import {
  ObservationSubscriptionId,
  ProjectId,
  ThreadId,
  BindingId,
  ConversationId,
  RequestId,
  Revision,
  SourceDisclosureId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { ExperienceFragment, ExperienceQuery } from "@exodus/contracts/source";
import {
  BUILTIN_OBSERVATION_SOURCE_KINDS,
  EnvironmentSourceRegistry,
  layerEmpty,
} from "@exodus/observation-core/source";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import {
  createSourceDisclosureInTx,
  revokeSourceDisclosureInTx,
} from "../../../src/access/disclosure/sourceDisclosureStore.ts";
import { SourceAccessLookupPort } from "../../../src/access/disclosure/sourceAccessPorts.ts";
import { isPrivateObservationSourceLive } from "../../../src/observation/subscription/externalCollectionAuthority.ts";
import { seedSubscription } from "../../observation/truth/observationLedger.testkit.ts";
import { ContextAssembler } from "../../../src/execution/context/ContextAssembler.ts";
import {
  ExperiencePort,
  ExperienceRetrievalPolicy,
} from "../../../src/source/experience/ExperiencePort.ts";
import { lookupFormalSource } from "../../../src/source/reader/SourceReader.ts";
import {
  createFormalSource,
  reviseFormalSource,
  tombstoneFormalSource,
} from "../../../src/source/reader/sourceStore.ts";
import { traceSqlRouting } from "../../testkit/sqlite/SqliteRouting.ts";
import {
  botId,
  grantProject,
  insertBinding,
  insertConversation,
  insertSource,
  projectA,
  projectB,
  roomCaller,
  roomId,
  seedMainBot,
  seedRoomMember,
  seedWorker,
  workerCaller,
} from "../../access/session/Authorization.testkit.ts";
import {
  fixtureFault,
  input,
  layer,
  persistProjectSource,
  projectSource,
} from "./ContextAssembler.testkit.ts";

const now = "2026-11-24T00:00:00.000Z";
const sourceVersion = (id: string) => ({ sourceId: SourceId.make(id), revision: Revision.make(1) });

const persistPrivateSource = Effect.fn("ExperienceFixture.persistPrivateSource")(function* (
  id: string,
) {
  const source = sourceVersion(id);
  yield* createFormalSource({
    ...source,
    owner: { kind: "user_private" },
    locator: { kind: "environment_event", subscriptionId: "experience", eventId: id },
    author: { kind: "system" },
    digest: "private-digest",
    publicationStatus: "committed",
    createdAt: now,
  });
  return source;
});

const seedDisclosureReceipts = Effect.fn("ExperienceFixture.seedDisclosureReceipts")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_command_receipts (
      request_id, receipt_id, command, request_digest, payload_hash,
      outcome_json, attempt_id, native_commands_json, created_at
    ) VALUES
      ('request-experience-grant', 'receipt-experience-grant', 'exodus.disclosure.grant', 'grant', 'grant',
        '{"kind":"success","value":{}}', NULL, '[]', ${now}),
      ('request-experience-revoke', 'receipt-experience-revoke', 'exodus.disclosure.revoke', 'revoke', 'revoke',
        '{"kind":"success","value":{}}', NULL, '[]', ${now})
  `;
});

it.effect("adds no fragments or SQLite probes with the default disabled provider", () =>
  Effect.gen(function* () {
    const { assemble } = yield* ContextAssembler;
    const queries = traceSqlRouting();
    const disabled = yield* queries.trace(assemble(input));
    assert(disabled.kind === "prepared");
    assert.equal(disabled.dynamicContext, "");
    assert.deepEqual(disabled.evidence.selectedSources, []);

    const { stableChars, currentRequestChars } = disabled.evidence.budgetSummary;
    const noDynamicBudget = traceSqlRouting();
    const baseline = yield* noDynamicBudget.trace(
      assemble({
        ...input,
        budget: {
          ...input.budget,
          totalBudget: input.budget.reservedOutputBudget + stableChars + currentRequestChars,
        },
      }),
    );
    assert(baseline.kind === "prepared");
    assert.deepEqual(
      queries.queries.map(({ query }) => query),
      noDynamicBudget.queries.map(({ query }) => query),
    );
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "rechecks recalled revisions and disclosures after retrieval and fits authorized fragments into the remaining budget",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("grant-experience-project");
      yield* grantProject("grant-experience-oversize-project", { projectId: projectB });
      const trigger = projectSource("experience-trigger");
      const explicit = projectSource("experience-explicit");
      const safe = projectSource("experience-safe");
      const large = projectSource("experience-oversized", projectB);
      const deleted = projectSource("experience-deleted");
      const stale = projectSource("experience-stale");
      const other = projectSource(
        "experience-other-project",
        ProjectId.make("project:no-recall-grant"),
      );
      yield* Effect.forEach(
        [trigger, explicit, safe, large, deleted, stale, other],
        persistProjectSource,
      );
      yield* tombstoneFormalSource({ ...deleted, deletedAt: now });
      yield* reviseFormalSource({ ...stale, digest: "revision-two" });
      const subscription = ObservationSubscriptionId.make("experience");
      yield* seedSubscription(subscription, BUILTIN_OBSERVATION_SOURCE_KINDS.webhook);
      const sourceLookup = {
        ...(yield* SourceAccessLookupPort),
        isPrivateObservationSourceLive: isPrivateObservationSourceLive(
          yield* EnvironmentSourceRegistry,
        ),
      };
      assert.isTrue(yield* sourceLookup.isPrivateObservationSourceLive(subscription));
      const undisclosed = yield* persistPrivateSource("experience-undisclosed");
      const revoked = yield* persistPrivateSource("experience-revoked");
      yield* seedDisclosureReceipts();
      const sql = yield* SqlClient.SqlClient;
      const disclosureId = SourceDisclosureId.make("experience-disclosure");
      yield* sql.withTransaction(
        createSourceDisclosureInTx({
          disclosureId,
          targetBotId: botId,
          sourceId: revoked.sourceId,
          sourceRevision: revoked.revision,
          commandRequestId: RequestId.make("request-experience-grant"),
        }),
      );

      const { assemble } = yield* ContextAssembler;
      const request = {
        ...input,
        current: { source: trigger, text: "Current request for recall" },
        references: [
          { category: "explicit_reference", source: explicit, text: "Explicit context" },
        ],
      } as const;
      const baseline = yield* assemble(request);
      assert(baseline.kind === "prepared");
      const remainingBudget = 200;
      const fragments: ReadonlyArray<ExperienceFragment> = [
        { source: undisclosed, text: "UNDISCLOSED_SECRET" },
        { source: revoked, text: "REVOKED_SECRET" },
        { source: deleted, text: "DELETED_SECRET" },
        { source: stale, text: "STALE_SECRET" },
        { source: other, text: "OTHER_PROJECT_SECRET" },
        { source: explicit, text: "DUPLICATE_TEXT" },
        { source: safe, text: "Authorized recall" },
        { source: large, text: "Oversize text".repeat(remainingBudget) },
      ];
      const queries: ExperienceQuery[] = [];
      const recalled = yield* assemble({
        ...request,
        budget: {
          ...input.budget,
          totalBudget:
            input.budget.totalBudget -
            baseline.evidence.budgetSummary.remainingDynamicBudget +
            remainingBudget,
        },
      }).pipe(
        Effect.provideService(SourceAccessLookupPort, sourceLookup),
        Effect.provideService(ExperiencePort, {
          retrieve: (query) =>
            sql
              .withTransaction(
                revokeSourceDisclosureInTx({
                  disclosureId,
                  commandRequestId: RequestId.make("request-experience-revoke"),
                }),
              )
              .pipe(
                Effect.provideService(SqlClient.SqlClient, sql),
                Effect.orDie,
                Effect.map(() => {
                  queries.push(query);
                  return { kind: "retrieved" as const, fragments };
                }),
              ),
        }),
      );
      assert(recalled.kind === "prepared");
      assert.deepEqual(queries, [
        {
          kind: "main",
          botId,
          conversationId: input.caller.conversationId,
          projectId: projectA,
          query: request.current.text,
          maxFragments: 16,
          maxChars: remainingBudget,
          triggerSourceRefs: [sourceVersion("experience-trigger")],
          allowedOwners: [
            { kind: "bot_private", botId },
            { kind: "project", projectId: projectA },
          ],
        },
      ]);
      assert(recalled.dynamicContext.startsWith(baseline.dynamicContext));
      assert.include(recalled.dynamicContext, "Authorized recall");
      for (const fragment of fragments.filter(({ source }) => source.sourceId !== safe.sourceId)) {
        assert.notInclude(JSON.stringify(recalled), fragment.text);
      }
      assert.deepEqual(
        recalled.evidence.excludedMaterials.map(({ reason }) => reason),
        [
          "disclosure_missing",
          "disclosure_revoked",
          "deleted",
          "revision_mismatch",
          "project_grant_missing",
          "duplicate_source",
          "budget_exceeded",
        ],
      );
      const fragmentChars = recalled.dynamicContext.length - baseline.dynamicContext.length;
      assert.deepEqual(
        recalled.evidence.selectedSources.filter(({ category }) => category === "experience"),
        [{ ...sourceVersion("experience-safe"), category: "experience", charCount: fragmentChars }],
      );
      assert.equal(
        recalled.evidence.budgetSummary.remainingDynamicBudget,
        remainingBudget - fragmentChars,
      );
      const dependencies = yield* sql<{ project_id: string }>`
        SELECT project_id FROM exodus_binding_source_dependencies WHERE binding_id = ${input.caller.bindingId}
      `;
      assert.deepEqual(dependencies, [{ project_id: projectA }]);
    }).pipe(Effect.provide(Layer.merge(layer, layerEmpty))),
);

it.effect(
  "binds Room and Fork retrieval to their host scopes and distinguishes a retrieval fault from empty results",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* seedRoomMember();
      const roomSource = sourceVersion("experience-room-request");
      yield* insertSource({
        ...roomSource,
        ownerKind: "room",
        ownerId: roomId,
        nativeKind: "room_message",
        scopeId: roomId,
        nativeId: "room-message",
      });
      const source = yield* lookupFormalSource(roomSource.sourceId);
      assert(source !== undefined);

      const forkCaller = {
        ...input.caller,
        kind: "bot_fork",
        bindingId: BindingId.make("binding:experience-fork"),
        conversationId: ConversationId.make("conversation:experience-fork"),
        threadId: ThreadId.make("thread:experience-fork"),
        projectId: null,
      } as const;
      yield* insertConversation(forkCaller.conversationId, "fork", botId, null);
      yield* insertBinding(forkCaller);
      const { assemble } = yield* ContextAssembler;
      const queries: ExperienceQuery[] = [];
      const retrieve = (query: ExperienceQuery) =>
        Effect.sync(() => {
          queries.push(query);
          return { kind: "retrieved" as const, fragments: [] };
        });
      const room = yield* assemble({
        ...input,
        caller: roomCaller,
        current: { source, text: "Room query" },
      }).pipe(Effect.provideService(ExperiencePort, { retrieve }));
      const fork = yield* assemble({ ...input, caller: forkCaller }).pipe(
        Effect.provideService(ExperiencePort, { retrieve }),
      );
      assert(room.kind === "prepared" && fork.kind === "prepared");
      assert.equal(room.dynamicContext, "");
      assert.equal(fork.dynamicContext, "");
      assert.include(queries[0], {
        kind: "room",
        roomId,
        botId,
        conversationId: roomCaller.conversationId,
      });
      assert.include(queries[1], {
        kind: "fork",
        botId,
        conversationId: forkCaller.conversationId,
      });
      assert.notProperty(queries[1], "projectId");
      assert.deepEqual(queries[0]?.allowedOwners, [
        { kind: "room", roomId },
        { kind: "project", projectId: projectA },
      ]);
      assert.deepEqual(queries[1]?.allowedOwners, [{ kind: "bot_private", botId }]);
      const failure = yield* assemble(input).pipe(
        Effect.provideService(ExperiencePort, {
          retrieve: () => Effect.fail(fixtureFault),
        }),
        Effect.provideService(ExperienceRetrievalPolicy, "reject"),
      );
      assert(failure.kind === "rejected");
      assert.deepEqual(failure.rejection, { kind: "experience_retrieval_fault" });
      assert.notProperty(failure, "dynamicContext");
      const degraded = yield* assemble(input).pipe(
        Effect.provideService(ExperiencePort, {
          retrieve: () => Effect.fail(fixtureFault),
        }),
      );
      assert(degraded.kind === "prepared");
      assert.equal(
        degraded.evidence.excludedMaterials.filter(
          (material) => material.reason === "experience_unavailable",
        ).length,
        1,
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("never calls retrieval for an ephemeral Worker", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    yield* seedWorker();
    const { assemble } = yield* ContextAssembler;
    const calls: ExperienceQuery[] = [];
    const worker = yield* assemble({ ...input, caller: workerCaller }).pipe(
      Effect.provideService(ExperiencePort, {
        retrieve: (query) => {
          calls.push(query);
          return Effect.die("ephemeral Worker attempted Bot experience retrieval");
        },
      }),
    );
    assert(worker.kind === "prepared");
    assert.equal(worker.dynamicContext, "");
    assert.deepEqual(calls, []);
  }).pipe(Effect.provide(layer)),
);
