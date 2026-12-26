import { expect, it } from "@effect/vitest";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import {
  MessageId,
  ProviderInstanceId,
  Revision,
  RunId,
} from "@exodus/contracts/protocol/identity";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { verifyHumanReadPrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { publishMainUserMessage } from "../../../src/source/reader/mainMessageSources.ts";
import {
  confirmEditorMaterialAttachment,
  readEditorMaterialSummary,
  recordEditorMaterial,
} from "../../../src/execution/context/editorMaterialEvidence.ts";
import {
  persistContextEvidence,
  settlePreparedContextEvidence,
} from "../../../src/execution/context/contextEvidence.ts";
import { CurrentFileSource } from "../../../src/workspace/files/observation/workspaceFilePreview.ts";
import { makeEditorMaterialQueryHandlers } from "../../../src/transport/ws/handlers/queries/editorMaterialQueryHandlers.ts";
import { EXODUS_TIMELINE_QUERY_METHODS } from "@exodus/contracts/protocol/rpc";
import {
  botId,
  grantProject,
  projectA,
  revokeProject,
  seedMainBot,
  threadId,
} from "../../access/session/Authorization.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";

const principal = verifyHumanReadPrincipal({
  sessionId: "material-reader",
  subject: "owner",
  scopes: [AuthOrchestrationReadScope, AuthFilesystemReadScope],
});
const messageId = MessageId.make("material-question");
const runId = RunId.make("material-run");
const assemblyId = "12345678-1234-4234-8234-123456789abc";
const input = { threadId, messageId };
const source = {
  read: () => Effect.succeed({ state: "unavailable" as const }),
  readDisclosure: () => Effect.succeed({ selection: "secret selected text" }),
};

const setup = Effect.fn("EditorMaterialFixture.setup")(function* () {
  yield* seedMainBot();
  yield* grantProject("material-grant");
  const snapshot = yield* seedExecutionRun({
    runId,
    ordinal: 1,
    cwd: "/workspace",
    modelSelection: {
      instanceId: ProviderInstanceId.make("pi"),
      model: "local/fixture",
      effort: "off",
    },
    editorDisclosure: {
      botId,
      messageId,
      grantRevision: Revision.make(1),
      target: {
        projectId: projectA,
        directory: "/workspace",
        relativePath: "private.txt",
        revision: { digest: "a".repeat(64), byteSize: 20, mtimeNs: "123" },
        includeName: false,
        diagnostics: false,
        selection: { from: 2, to: 8 },
      },
    },
  });
  yield* publishMainUserMessage({
    botId,
    projectId: projectA,
    threadId,
    messageId,
    text: "Question only",
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  yield* persistContextEvidence(runId, ExecutionSnapshotId.make(`snapshot:${runId}`), {
    assemblyId,
    status: "prepared",
    personaVersionRefs: snapshot.personaVersionRefs,
    stableSectionStatus: [],
    selectedSources: [],
    excludedMaterials: [],
    budgetSummary: {
      totalBudget: 1000,
      reservedOutputBudget: 100,
      stableChars: 0,
      currentRequestChars: 0,
      dynamicChars: 0,
      remainingDynamicBudget: 900,
    },
  });
  return snapshot;
});

it.live("keeps existing query handlers available without optional file services", () =>
  Effect.gen(function* () {
    const handlers = yield* makeEditorMaterialQueryHandlers(Effect.undefined);
    expect(yield* handlers[EXODUS_TIMELINE_QUERY_METHODS.editorMaterialSummary](input)).toEqual({
      kind: "unavailable",
    });
  }),
);

it.live(
  "does not turn submitted legacy evidence or malformed metadata into proof of providing material",
  () =>
    Effect.gen(function* () {
      yield* setup();
      yield* settlePreparedContextEvidence(runId, "submitted", [assemblyId]);
      expect(yield* readEditorMaterialSummary(principal, input)).toMatchObject({
        kind: "summary",
        attempts: [
          {
            preparation: "unconfirmed",
            processed: null,
            provided: "unconfirmed",
            modelRead: "unknown",
          },
        ],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_context_evidence SET evidence_json = json_set(evidence_json, '$.editorMaterials', 'broken') WHERE run_id=${runId}`;
      expect((yield* Effect.result(readEditorMaterialSummary(principal, input)))._tag).toBe(
        "Failure",
      );
    }).pipe(Effect.provideService(CurrentFileSource, source), Effect.provide(layer)),
);

it.live(
  "keeps selection, processing, runtime attachment and model reading separate without retaining content",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* setup();
      const materialId = yield* recordEditorMaterial(runId, assemblyId, snapshot, {
        processedSelection: "",
      });
      const prepared = yield* readEditorMaterialSummary(principal, input);
      expect(prepared).toMatchObject({
        kind: "summary",
        attempts: [
          {
            preparation: "prepared",
            processed: true,
            provided: "unconfirmed",
            modelRead: "unknown",
          },
        ],
      });
      expect(yield* confirmEditorMaterialAttachment(runId, [assemblyId], "wrong-material")).toBe(
        false,
      );
      expect(yield* confirmEditorMaterialAttachment(runId, [assemblyId], undefined)).toBe(false);
      expect(yield* confirmEditorMaterialAttachment(runId, [assemblyId], materialId)).toBe(true);
      yield* settlePreparedContextEvidence(runId, "submitted", [assemblyId]);
      expect(yield* confirmEditorMaterialAttachment(runId, [assemblyId], materialId)).toBe(false);
      const attached = yield* readEditorMaterialSummary(principal, input);
      expect(attached).toMatchObject({
        kind: "summary",
        attempts: [{ processed: true, provided: "request_attached", modelRead: "unknown" }],
      });
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{
        evidence: string;
      }>`SELECT evidence_json AS evidence FROM exodus_context_evidence WHERE run_id=${runId}`;
      expect(rows[0]!.evidence).not.toContain("secret selected text");
      expect(rows[0]!.evidence).not.toContain("private.txt");
      expect(JSON.stringify(attached)).not.toContain("requestRole");
      expect(JSON.stringify(attached)).not.toContain("processing");
      expect(JSON.stringify(attached)).not.toContain("materialId");
    }).pipe(
      Effect.provideService(CurrentFileSource, source),
      Effect.provide(Layer.merge(layer, SecureRandom.layerWebCrypto)),
    ),
);

it.live(
  "does not infer providing from submitted and chooses only the attested candidate after repeated assembly",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* setup();
      const first = yield* recordEditorMaterial(runId, assemblyId, snapshot, {
        selection: "first secret",
      });
      yield* recordEditorMaterial(runId, assemblyId, snapshot, {
        processedSelection: "other secret",
      });
      expect(yield* readEditorMaterialSummary(principal, input)).toMatchObject({
        kind: "summary",
        attempts: [{ preparation: "ambiguous", processed: null, provided: "unconfirmed" }],
      });
      yield* confirmEditorMaterialAttachment(runId, [assemblyId], first);
      yield* settlePreparedContextEvidence(runId, "submitted", [assemblyId]);
      expect(yield* readEditorMaterialSummary(principal, input)).toMatchObject({
        kind: "summary",
        attempts: [{ preparation: "prepared", processed: false, provided: "request_attached" }],
      });
    }).pipe(
      Effect.provideService(CurrentFileSource, source),
      Effect.provide(Layer.merge(layer, SecureRandom.layerWebCrypto)),
    ),
);

it.live(
  "rechecks human scope, pinned grant, deletion and source availability instead of serving the old summary",
  () =>
    Effect.gen(function* () {
      const snapshot = yield* setup();
      yield* recordEditorMaterial(runId, assemblyId, snapshot, {
        selection: "secret selected text",
      });
      expect(yield* readEditorMaterialSummary(undefined, input)).toEqual({ kind: "unavailable" });
      const noFiles = verifyHumanReadPrincipal({
        sessionId: "read-only",
        subject: "owner",
        scopes: [AuthOrchestrationReadScope],
      });
      expect(yield* readEditorMaterialSummary(noFiles, input)).toEqual({ kind: "unavailable" });
      expect(yield* readEditorMaterialSummary(principal, input)).toMatchObject({ kind: "summary" });
      expect(
        yield* readEditorMaterialSummary(principal, input).pipe(
          Effect.provideService(CurrentFileSource, {
            ...source,
            readDisclosure: () => Effect.succeed(null),
          }),
        ),
      ).toEqual({ kind: "unavailable" });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_source_refs SET deleted_at='2026-12-02T00:00:00.000Z' WHERE native_id=${messageId}`;
              expect(yield* readEditorMaterialSummary(principal, input)).toEqual({
                kind: "unavailable",
              });
              return yield* Effect.fail("rollback deleted_source" as const);
            }),
          )
          .pipe(Effect.flip),
      ).toBe("rollback deleted_source");
      expect(
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`UPDATE exodus_bots SET lifecycle='deleting', is_main=0, deletion_barrier_at='2026-12-02T00:00:00.000Z' WHERE bot_id=${botId}`;
              expect(yield* readEditorMaterialSummary(principal, input)).toEqual({
                kind: "unavailable",
              });
              return yield* Effect.fail("rollback deleting_bot" as const);
            }),
          )
          .pipe(Effect.flip),
      ).toBe("rollback deleting_bot");
      yield* revokeProject("material-revoke");
      expect(yield* readEditorMaterialSummary(principal, input)).toEqual({ kind: "unavailable" });
      yield* grantProject("material-regrant");
      expect(yield* readEditorMaterialSummary(principal, input)).toEqual({ kind: "unavailable" });
    }).pipe(
      Effect.provideService(CurrentFileSource, source),
      Effect.provide(Layer.merge(layer, SecureRandom.layerWebCrypto)),
    ),
);
