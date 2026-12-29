import { expect, it } from "@effect/vitest";
import {
  ApproveProjectGrantRequestCommand,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
} from "@exodus/contracts/access";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import { MainSendCommand } from "@exodus/contracts/conversation";
import { BotId, MessageId, ProjectId, RequestId, RunId } from "@exodus/contracts/protocol/identity";
import { MatterChange, WorkCancelCommand, WorkRetryCommand } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import { verifyHumanOperatePrincipal } from "../../../src/access/session/HumanPrincipal.ts";
import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { ExodusRuntimeAdapter } from "../../../src/conversation/main/ExodusRuntimeAdapter.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { workbenchDocuments } from "../../../src/work/document/workbenchDocuments.ts";
import { documentRows, location } from "../../../src/work/document/workbenchDocumentCatalog.ts";
import { WorkService } from "../../../src/work/item/workService.ts";
import {
  readWorkAttemptInTx,
  recordAttemptTerminalInTx,
} from "../../../src/work/item/workStore.ts";
import {
  prepareRequestMatterWork,
  requestMatterWorkInTx,
} from "../../../src/work/matter/matterWork.ts";
import { queryMatterWorkControl } from "../../../src/work/matter/matterWorkControl.ts";
import { changeMatter, queryMatters } from "../../../src/work/matter/matters.ts";
import { settleWorkerResultInTx } from "../../../src/work/result/workResultPublication.ts";
import { WorkspaceFileSystem } from "../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import { insertBot } from "../../access/session/Authorization.testkit.ts";
import {
  bindRun,
  bindWorker,
  botId,
  draft,
  makeMatterRuntime,
  now,
  principal,
  readRequests,
  seed,
  send,
  startedWork,
  startOutcome,
  workerRequest,
  workState,
} from "./matterWork.testkit.ts";

const owner = verifyHumanOperatePrincipal({
  sessionId: principal.sessionId,
  subject: principal.subject,
  scopes: [...principal.scopes, AuthFilesystemReadScope, AuthFilesystemWriteScope],
})!;
const runtime = makeMatterRuntime(undefined, true);
const decodeMatterChange = Schema.decodeEffect(MatterChange);
const documentOwner = BotId.make("bot:private-document-owner");
const contents = "Private proof and restrictions; never disclosed to the executing Bot.";

const setup = Effect.fn("MatterWorkDocumentsTest.setup")(function* () {
  yield* seed();
  yield* insertBot(documentOwner);
  const saved = yield* workbenchDocuments(
    {
      action: "create",
      botId: documentOwner,
      name: "private-proof.md",
      contents,
    },
    owner,
  );
  if (saved.kind !== "saved") return yield* Effect.die(saved);
  const documentId = saved.document.documentId;
  const matter = yield* changeMatter(owner, {
    action: "organize",
    requestId: RequestId.make("matter-with-document"),
    draft: { ...draft, documentIds: [documentId] },
  });
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir } = yield* ServerConfig;
  const [row] = yield* documentRows(documentId);
  if (!row) return yield* Effect.die("Expected the saved document catalog entry");
  const target = location(baseDir, row);
  return {
    matter,
    documentId,
    digest: saved.digest,
    fs,
    path,
    file: path.join(target.cwd, target.relativePath),
  };
});

const admit = Effect.fn("MatterWorkDocumentsTest.admit")(function* (
  envelope: ReturnType<typeof send>,
) {
  const receipt = yield* (yield* ExodusRuntimeAdapter).dispatchMainCommand<typeof MainSendCommand>(
    envelope,
    owner,
  );
  if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt);
  return { receipt, result: receipt.outcome.value };
});

it.effect(
  "captures the actual file version and keeps private document references out of Bot inputs",
  () =>
    Effect.gen(function* () {
      const { matter, documentId, digest, fs, file } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const actual = "A revision written outside Exodus before the human delegated the work.";
      yield* fs.writeFileString(file, actual);
      const open = yield* queryMatters(owner, { action: "open", matterId: matter.matterId });
      expect(open).toMatchObject({ kind: "open", canRequestWork: true });
      const accepted = yield* admit(send("document-main", matter));
      const [request] = yield* readRequests;
      const basis = JSON.parse(request!.basis) as {
        documents: { documentId: string; digest: string; locationDigest: string }[];
      };
      expect(basis.documents).toEqual([
        { documentId, digest: expect.any(String), locationDigest: expect.any(String) },
      ]);
      expect(basis.documents[0]!.digest).not.toBe(digest);
      expect(request!.basis).not.toContain(actual);
      expect(request!.basis).not.toContain(file);
      expect(
        yield* workbenchDocuments(
          { action: "version", documentId, digest: basis.documents[0]!.digest },
          owner,
        ),
      ).toEqual({ kind: "version", digest: basis.documents[0]!.digest, contents: actual });
      const actor = yield* bindRun(accepted.result);
      startedWork(
        yield* (yield* WorkService).startWorker(
          workerRequest("document-worker", accepted.result),
          actor,
        ),
      );
      const inputs = JSON.stringify({
        snapshots: yield* sql`SELECT snapshot_json FROM exodus_execution_snapshots`,
        outbox: yield* sql`SELECT payload_json FROM exodus_effect_outbox`,
      });
      for (const privateValue of [
        actual,
        contents,
        documentId,
        "private-proof.md",
        basis.documents[0]!.digest,
        basis.documents[0]!.locationDigest,
      ])
        expect(inputs).not.toContain(privateValue);
      expect(yield* sql`SELECT * FROM exodus_workbench_shares`).toEqual([]);
      expect(yield* workbenchDocuments({ action: "read", documentId, botId })).toEqual({
        kind: "denied",
      });
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["external edit", "matter pause"] as const)(
  "rechecks document-backed Worker permissions after %s while preserving cancellation and result review",
  (change) =>
    Effect.gen(function* () {
      const { matter, fs, file } = yield* setup();
      const main = yield* admit(send("document-control-main", matter));
      const actor = yield* bindRun(main.result);
      const work = yield* WorkService;
      const worker = startedWork(
        yield* work.startWorker(workerRequest("document-control-worker", main.result), actor),
      );
      const credential = yield* bindWorker(worker.attempt);
      const authorization = yield* SourceAuthorization;
      expect((yield* authorization.authorizeExecution(credential)).decision).toBe("allow");
      expect(yield* authorization.readAuthorizedToolIds(credential)).toBeDefined();
      expect(yield* queryMatterWorkControl(owner, matter.matterId)).toMatchObject({
        kind: "workControl",
        items: [{ workItemId: worker.workItem.workItemId, control: "allowed" }],
      });
      let current = matter;
      if (change === "external edit")
        yield* fs.writeFileString(file, "The human changed the adopted restriction externally.");
      else
        current = yield* changeMatter(owner, {
          action: "status",
          requestId: RequestId.make("pause-document-work"),
          matterId: matter.matterId,
          expectedVersion: matter.version,
          status: "paused",
        });
      expect((yield* authorization.authorizeExecution(credential)).decision).toBe("deny");
      expect(yield* authorization.readAuthorizedToolIds(credential)).toBeUndefined();
      const blocked = yield* queryMatterWorkControl(owner, matter.matterId);
      expect(blocked).toMatchObject({
        kind: "workControl",
        items: [{ attemptId: worker.attempt.attemptId, phase: "accepted", control: "blocked" }],
      });
      if (blocked.kind !== "workControl" || !blocked.items[0])
        return yield* Effect.die("Expected document-backed work controls");
      expect(blocked.items[0].stop.command).toBe(WorkCancelCommand);
      expect(
        (yield* work.dispatch({
          ...blocked.items[0].stop,
          requestId: RequestId.make("cancel-document-work"),
        })).outcome.kind,
      ).toBe("success");
      const sql = yield* SqlClient.SqlClient;
      yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: worker.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "Late runtime outcome after document-backed execution was blocked",
          now,
        }),
      );
      expect((yield* readWorkAttemptInTx(worker.attempt.attemptId))?.phase).toBe(
        "result_committed",
      );
      expect(
        yield* queryMatters(owner, { action: "workResults", matterId: matter.matterId }),
      ).toMatchObject({
        kind: "workResults",
        items: [{ attemptId: worker.attempt.attemptId, outcome: "failed" }],
      });
      yield* changeMatter(owner, {
        action: "acknowledgeResult",
        requestId: RequestId.make("review-blocked-document-work"),
        matterId: matter.matterId,
        expectedVersion: current.version,
        attemptId: worker.attempt.attemptId,
        result: null,
      });
      expect(
        yield* queryMatters(owner, { action: "workResults", matterId: matter.matterId }),
      ).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "requires the human filesystem scope for a new delegation but replays a committed send",
  () =>
    Effect.gen(function* () {
      const { matter, fs, file } = yield* setup();
      const main = yield* ExodusRuntimeAdapter;
      expect(
        (yield* main.dispatchMainCommand(send("missing-read-scope", matter), principal)).outcome,
      ).toMatchObject({ kind: "error", error: { _tag: "permission_denied" } });
      expect(yield* readRequests).toEqual([]);
      const envelope = send("authorized-document", matter);
      const accepted = yield* admit(envelope);
      yield* fs.remove(file);
      expect(yield* main.dispatchMainCommand(envelope, principal)).toEqual(accepted.receipt);
      expect(
        (yield* main.dispatchMainCommand(send("missing-file", matter), owner)).outcome,
      ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
      expect(yield* readRequests).toHaveLength(1);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["edit", "missing", "recovery", "move"] as const)(
  "rejects an old Worker claim after document %s and preserves the immutable captured version",
  (change) =>
    Effect.gen(function* () {
      const { matter, documentId, digest, fs, file } = yield* setup();
      const accepted = yield* admit(send("before-document-change", matter));
      const actor = yield* bindRun(accepted.result);
      const sql = yield* SqlClient.SqlClient;
      if (change === "edit")
        yield* fs.writeFileString(file, "Changed restriction in the ordinary file.");
      if (change === "missing") yield* fs.remove(file);
      if (change === "recovery")
        yield* sql`UPDATE exodus_workbench_documents SET pending_digest='unrecovered' WHERE document_id=${documentId}`;
      if (change === "move")
        yield* sql`UPDATE exodus_workbench_documents SET move_kind='trash',move_to='uncommitted.md' WHERE document_id=${documentId}`;
      const before = yield* workState;
      expect(
        yield* startOutcome(workerRequest("old-document-claim", accepted.result), actor),
      ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
      expect(yield* workState).toEqual(before);
      expect(
        yield* sql`SELECT contents FROM exodus_workbench_versions WHERE document_id=${documentId} AND digest=${digest}`,
      ).toEqual([{ contents }]);
    }).pipe(Effect.provide(runtime)),
);

it.effect("rejects an old delegation after a completed trash move and renamed restore", () =>
  Effect.gen(function* () {
    const { matter, documentId, digest } = yield* setup();
    const main = yield* admit(send("before-document-move", matter));
    const actor = yield* bindRun(main.result);
    expect(yield* workbenchDocuments({ action: "trash", documentId }, owner)).toEqual({
      kind: "ok",
    });
    const inventory = yield* workbenchDocuments({ action: "list", includeTrash: true }, owner);
    if (inventory.kind !== "list") return yield* Effect.die(inventory);
    const trashToken = inventory.documents.find(
      (document) => document.documentId === documentId,
    )?.trashToken;
    if (!trashToken) return yield* Effect.die("Expected the completed trash receipt");
    expect(
      yield* workbenchDocuments(
        { action: "restore", documentId, trashToken, name: "renamed-proof.md" },
        owner,
      ),
    ).toEqual({ kind: "ok" });
    const restored = yield* workbenchDocuments({ action: "read", documentId }, owner);
    expect(restored).toMatchObject({
      kind: "read",
      digest,
      contents,
      document: { title: "renamed-proof.md" },
    });
    const [row] = yield* documentRows(documentId);
    expect(row).toMatchObject({ pendingMove: null, trashToken: null });
    expect(yield* queryMatters(owner, { action: "open", matterId: matter.matterId })).toMatchObject(
      { canRequestWork: true },
    );
    const before = yield* workState;
    expect(
      yield* startOutcome(workerRequest("after-renamed-restore", main.result), actor),
    ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
    expect(yield* workState).toEqual(before);
  }).pipe(Effect.provide(runtime)),
);

it.effect(
  "lets the owner remove and readopt documents while binding unavailable cleanup to its slot and version",
  () =>
    Effect.gen(function* () {
      const { matter, documentId, fs, file } = yield* setup();
      const edit = { action: "editText", matterId: matter.matterId, text: draft.text } as const;
      for (const operations of [
        { addDocumentId: documentId, removeDocumentId: documentId },
        { addDocumentId: documentId, removeUnavailableDocumentIndex: 0 },
        { removeDocumentId: documentId, removeUnavailableDocumentIndex: 0 },
      ])
        expect(
          yield* Effect.flip(
            decodeMatterChange({
              ...edit,
              ...operations,
              requestId: RequestId.make("conflicting-document-operations"),
              expectedVersion: matter.version,
            }),
          ),
        ).toMatchObject({ _tag: "SchemaError" });
      const removed = yield* changeMatter(owner, {
        ...edit,
        requestId: RequestId.make("remove-readable-document"),
        expectedVersion: matter.version,
        removeDocumentId: documentId,
      });
      expect(
        yield* queryMatters(owner, { action: "open", matterId: matter.matterId }),
      ).toMatchObject({ card: { outputs: [] } });
      const added = yield* changeMatter(owner, {
        ...edit,
        requestId: RequestId.make("readopt-document"),
        expectedVersion: removed.version,
        addDocumentId: documentId,
      });
      expect(
        yield* queryMatters(owner, { action: "open", matterId: matter.matterId }),
      ).toMatchObject({ card: { outputs: [{ documentId, title: "private-proof.md" }] } });
      expect(
        yield* Effect.flip(
          changeMatter(principal, {
            ...edit,
            requestId: RequestId.make("remove-readable-document-without-scope"),
            expectedVersion: added.version,
            removeDocumentId: documentId,
          }),
        ),
      ).toEqual({ _tag: "target_invalidated" });
      yield* fs.remove(file);
      expect(
        yield* queryMatters(owner, { action: "open", matterId: matter.matterId }),
      ).toMatchObject({ card: { outputs: [] }, unavailableDocumentIndices: [0] });
      const hidden = yield* queryMatters(principal, { action: "open", matterId: matter.matterId });
      expect(hidden).toMatchObject({ card: { outputs: [] } });
      expect(hidden).not.toHaveProperty("unavailableDocumentIndices");
      for (const [index, operation] of [
        { addDocumentId: documentId },
        { removeDocumentId: documentId },
        { removeUnavailableDocumentIndex: 0 },
      ].entries())
        expect(
          yield* Effect.flip(
            changeMatter(principal, {
              ...edit,
              ...operation,
              requestId: RequestId.make(`document-without-read-${index}`),
              expectedVersion: added.version,
            }),
          ),
        ).toEqual({ _tag: "target_invalidated" });
      yield* fs.writeFileString(file, contents);
      expect(
        yield* Effect.flip(
          changeMatter(owner, {
            ...edit,
            requestId: RequestId.make("cleanup-restored-document"),
            expectedVersion: added.version,
            removeUnavailableDocumentIndex: 0,
          }),
        ),
      ).toEqual({ _tag: "target_invalidated" });
      yield* fs.remove(file);
      const changed = yield* changeMatter(owner, {
        ...edit,
        requestId: RequestId.make("edit-before-document-cleanup"),
        expectedVersion: added.version,
        text: { ...draft.text, progress: "Updated while the file is missing" },
      });
      expect(
        yield* Effect.flip(
          changeMatter(owner, {
            ...edit,
            requestId: RequestId.make("cleanup-stale-document-slot"),
            expectedVersion: added.version,
            removeUnavailableDocumentIndex: 0,
          }),
        ),
      ).toMatchObject({ _tag: "version_conflict" });
      yield* changeMatter(owner, {
        ...edit,
        requestId: RequestId.make("cleanup-current-document-slot"),
        expectedVersion: changed.version,
        removeUnavailableDocumentIndex: 0,
      });
      const cleaned = yield* queryMatters(owner, { action: "open", matterId: matter.matterId });
      expect(cleaned).toMatchObject({ card: { outputs: [] } });
      expect(cleaned).not.toHaveProperty("unavailableDocumentIndices");
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "rechecks prepared file identity before committing the request and reads no body inside SQL",
  () =>
    Effect.gen(function* () {
      const { matter, fs, file } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const files = yield* WorkspaceFileSystem;
      let reads = 0;
      const prepared = yield* prepareRequestMatterWork(matter.matterId, owner).pipe(
        Effect.provideService(WorkspaceFileSystem, {
          ...files,
          readFile: (input) =>
            Effect.gen(function* () {
              expect(Option.isSome(yield* Effect.serviceOption(sql.transactionService))).toBe(
                false,
              );
              reads++;
              return yield* files.readFile(input);
            }),
        }),
      );
      expect(reads).toBe(1);
      yield* fs.writeFileString(file, "Replacement after preparation but before commit.");
      expect(
        yield* Effect.flip(
          sql.withTransaction(
            requestMatterWorkInTx(
              ExecutionSnapshotId.make("stale-document-preparation"),
              { matterId: matter.matterId, expectedVersion: matter.version },
              prepared,
            ),
          ),
        ),
      ).toEqual({ _tag: "target_invalidated" });
      expect(yield* readRequests).toEqual([]);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["deleted", "relocated"] as const)(
  "rejects the former document audience after its project is %s",
  (change) =>
    Effect.gen(function* () {
      const { matter, documentId, file, path, fs } = yield* setup();
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:document-audience");
      const root = path.dirname(file);
      // Adopt the fixture's existing ordinary file as a project document. Human
      // reads use the same catalog/root authority and require no Bot share or grant.
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,default_model_selection_json,
      scripts_json,created_at,updated_at,deleted_at,archived_at)
      VALUES (${projectId},'Document project',${root},NULL,'[]',${now},${now},NULL,NULL)`;
      yield* sql`UPDATE exodus_workbench_documents SET project_id=${projectId},project_root=${root}
      WHERE document_id=${documentId}`;
      const accepted = yield* admit(send("project-document-main", matter));
      const actor = yield* bindRun(accepted.result);
      if (change === "deleted")
        yield* sql`UPDATE exodus_projects SET deleted_at=${now} WHERE project_id=${projectId}`;
      else {
        const replacement = yield* fs.makeTempDirectoryScoped({
          prefix: "document-project-moved-",
        });
        yield* sql`UPDATE exodus_projects SET workspace_root=${replacement} WHERE project_id=${projectId}`;
      }
      const before = yield* workState;
      expect(
        yield* startOutcome(workerRequest("stale-document-audience", accepted.result), actor),
      ).toMatchObject({ kind: "error", error: { _tag: "target_invalidated" } });
      expect(yield* workState).toEqual(before);
    }).pipe(Effect.provide(runtime)),
);

it.effect("rolls back captured external revisions when the Main receipt cannot commit", () =>
  Effect.gen(function* () {
    const { matter, documentId, fs, file } = yield* setup();
    yield* fs.writeFileString(file, "Uncaptured external revision.");
    const sql = yield* SqlClient.SqlClient;
    const versions =
      yield* sql`SELECT * FROM exodus_workbench_versions WHERE document_id=${documentId}`;
    yield* sql`CREATE TRIGGER reject_document_main_receipt BEFORE INSERT ON exodus_command_receipts
      WHEN NEW.command='main.send' BEGIN SELECT RAISE(ABORT,'Main receipt unavailable'); END`;
    expect(
      yield* Effect.flip(
        (yield* ExodusRuntimeAdapter).dispatchMainCommand(send("document-rollback", matter), owner),
      ),
    ).toEqual({ _tag: "internal_fault" });
    expect(
      yield* sql`SELECT * FROM exodus_workbench_versions WHERE document_id=${documentId}`,
    ).toEqual(versions);
    expect(yield* readRequests).toEqual([]);
  }).pipe(Effect.provide(runtime)),
);

it.effect.each([false, true])(
  "project approval resumes a document-backed assignment only while its version remains current (changed=%s)",
  (changed) =>
    Effect.gen(function* () {
      const { matter, fs, file } = yield* setup();
      const accepted = yield* admit(send("document-grant-main", matter));
      const actor = yield* bindRun(accepted.result);
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("project:document-waiting");
      const [binding] = yield* sql<{
        cwd: string;
      }>`SELECT cwd FROM exodus_execution_bindings WHERE binding_id=${accepted.result.bindingId}`;
      yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,default_model_selection_json,
      scripts_json,created_at,updated_at,deleted_at,archived_at)
      VALUES (${projectId},'Waiting project',${binding!.cwd},NULL,'[]',${now},${now},NULL,NULL)`;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id,project_id,status,revision,created_at,updated_at)
      VALUES (${botId},${projectId},'revoked',1,${now},${now})`;
      const work = yield* WorkService;
      const request = workerRequest("document-grant-worker", accepted.result, { projectId });
      const receipt = yield* work.startWorker(request, actor);
      if (
        receipt.outcome.kind !== "success" ||
        !("kind" in receipt.outcome.value) ||
        receipt.outcome.value.kind !== "project_grant_pending"
      )
        return yield* Effect.die(receipt);
      const workItemId = receipt.outcome.value.workItem.workItemId;
      const dispatch = yield* makeCommandDispatch(owner);
      if (changed) yield* fs.writeFileString(file, "Changed before approval.");
      yield* sql`UPDATE exodus_runs SET status='completed',completed_at=${now} WHERE run_id=${actor.runId}`;
      const envelope = {
        command: ApproveProjectGrantRequestCommand,
        requestId: RequestId.make("document-approval"),
        payload: {
          requestId: receipt.outcome.value.request.requestId,
          expectedVersion: receipt.outcome.value.request.version,
          access: "work" as const,
        },
      } as const;
      const approved = yield* dispatch(envelope);
      expect(approved.outcome).toMatchObject(
        changed
          ? { kind: "error", error: { _tag: "target_invalidated" } }
          : { kind: "success", value: { resumedWorkItem: { workItemId, status: "running" } } },
      );
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE bot_id=${botId} AND project_id=${projectId}`,
      ).toEqual([{ status: changed ? "revoked" : "active" }]);
      expect(yield* sql`SELECT work_item_id AS workItemId FROM exodus_work_attempts`).toEqual(
        changed ? [] : [{ workItemId }],
      );
      yield* fs.remove(file);
      expect(yield* dispatch(envelope)).toEqual(approved);
      expect(yield* work.startWorker(request, actor)).toEqual(receipt);
    }).pipe(Effect.provide(runtime)),
);

it.effect.each([false, true])(
  "retries only an unchanged document version while retaining review of the old failure (changed=%s)",
  (changed) =>
    Effect.gen(function* () {
      const { matter, documentId, digest, fs, file } = yield* setup();
      const accepted = yield* admit(send("document-retry-main", matter));
      const actor = yield* bindRun(accepted.result);
      const work = yield* WorkService;
      const request = workerRequest("document-retry-worker", accepted.result);
      const receipt = yield* work.startWorker(request, actor);
      const worker = startedWork(receipt);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_runs SET status='completed',completed_at=${now} WHERE run_id=${actor.runId}`;
      const failed = yield* sql.withTransaction(
        recordAttemptTerminalInTx({
          attemptId: worker.attempt.attemptId,
          outcome: "failed",
          result: null,
          failureReason: "No report",
          now,
        }),
      );
      if (changed) yield* fs.writeFileString(file, "New draft prohibits the old action.");
      const retry = {
        command: WorkRetryCommand,
        requestId: RequestId.make("document-retry"),
        payload: {
          workItemId: failed.workItem.workItemId,
          expectedVersion: failed.workItem.version,
          prompt: "Retry the requested summary.",
        },
      } as const;
      const retried = yield* work.dispatch(retry);
      expect(retried.outcome).toMatchObject(
        changed
          ? { kind: "error", error: { _tag: "target_invalidated" } }
          : { kind: "success", value: { attempt: { attemptOrdinal: 2 } } },
      );
      yield* fs.remove(file);
      expect(yield* work.dispatch(retry)).toEqual(retried);
      expect(yield* work.startWorker(request, actor)).toEqual(receipt);
      expect(yield* workbenchDocuments({ action: "version", documentId, digest }, owner)).toEqual({
        kind: "version",
        digest,
        contents,
      });
      expect(
        yield* queryMatters(owner, { action: "workResults", matterId: matter.matterId }),
      ).toMatchObject({
        kind: "workResults",
        items: [{ attemptId: worker.attempt.attemptId, outcome: "failed" }],
      });
      yield* changeMatter(owner, {
        action: "acknowledgeResult",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make("review-old-document-result"),
        attemptId: worker.attempt.attemptId,
        result: null,
      });
      expect(
        yield* queryMatters(owner, { action: "workResults", matterId: matter.matterId }),
      ).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(runtime)),
);

it.effect.each(["revision", "no read scope", "missing", "legacy absent", "legacy empty"] as const)(
  "projects only currently readable frozen document versions and preserves report review after %s",
  (change) =>
    Effect.gen(function* () {
      const { matter, documentId, digest, fs, file } = yield* setup();
      const accepted = yield* admit(send("document-report-main", matter));
      const actor = yield* bindRun(accepted.result);
      const worker = startedWork(
        yield* (yield* WorkService).startWorker(
          workerRequest("document-report-worker", accepted.result),
          actor,
        ),
      );
      const sql = yield* SqlClient.SqlClient;
      const threadId = worker.attempt.childThreadId;
      const runId = RunId.make("run:document-report");
      const text =
        'A completed local report.\n```work-result\n{"status":"completed","artifacts":[],"unfinishedItems":[]}\n```';
      yield* sql`INSERT INTO exodus_threads(thread_id,payload_json) VALUES (${threadId},
        json_object('id',${threadId},'projectId',NULL,'title','Matter Worker',
          'runtimeMode','full-access','interactionMode','default','createdAt',${now},'updatedAt',${now},
          'archivedAt',NULL,'deletedAt',NULL))`;
      yield* sql`INSERT INTO exodus_runs
        (run_id,thread_id,ordinal,provider,provider_thread_id,status,requested_at,completed_at,payload_json)
        VALUES (${runId},${threadId},1,'pi',NULL,'completed',${now},${now},'{"pendingQuestion":false}')`;
      yield* sql`INSERT INTO exodus_messages
        (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
        VALUES (${MessageId.make("message:document-report")},${threadId},${runId},NULL,'assistant',0,
          ${now},${now},json_object('text',${text}))`;
      const committed = yield* sql.withTransaction(
        Effect.gen(function* () {
          const settled = yield* settleWorkerResultInTx(threadId, worker.workItem, runId, now);
          return yield* recordAttemptTerminalInTx({
            attemptId: worker.attempt.attemptId,
            ...settled,
            now,
          });
        }),
      );
      const result = committed.attempt.result;
      if (!result) return yield* Effect.die("Expected the committed report source");
      if (change === "missing") yield* fs.remove(file);
      if (change === "revision") {
        yield* fs.writeFileString(
          file,
          "A newer ordinary-file revision after the Worker finished.",
        );
        const current = yield* workbenchDocuments({ action: "read", documentId }, owner);
        if (current.kind !== "read") return yield* Effect.die(current);
        expect(current.digest).not.toBe(digest);
      }
      if (change === "legacy absent")
        yield* sql`UPDATE exodus_matter_work_requests SET basis_json=json_remove(basis_json,'$.documents')
          WHERE work_item_id=${worker.workItem.workItemId}`;
      if (change === "legacy empty")
        yield* sql`UPDATE exodus_matter_work_requests SET basis_json=json_set(basis_json,'$.documents',json('[]'))
          WHERE work_item_id=${worker.workItem.workItemId}`;
      const reader = change === "no read scope" ? principal : owner;
      const listed = yield* queryMatters(reader, {
        action: "workResults",
        matterId: matter.matterId,
      });
      if (listed.kind !== "workResults") return yield* Effect.die(listed);
      expect(listed.items).toHaveLength(1);
      if (change === "legacy absent" || change === "legacy empty")
        expect(listed.items[0]).not.toHaveProperty("documents");
      else
        expect(listed.items[0]?.documents).toEqual(
          change === "revision"
            ? [{ kind: "available", documentId, title: "private-proof.md", digest }]
            : [{ kind: "unavailable" }],
        );
      expect(
        yield* queryMatters(reader, {
          action: "readWorkResult",
          matterId: matter.matterId,
          attemptId: worker.attempt.attemptId,
          result,
          cursor: null,
        }),
      ).toMatchObject({ kind: "readWorkResult", page: { kind: "page", text } });
      yield* changeMatter(reader, {
        action: "acknowledgeResult",
        matterId: matter.matterId,
        expectedVersion: matter.version,
        requestId: RequestId.make("review-document-report"),
        attemptId: worker.attempt.attemptId,
        result,
      });
      expect(
        yield* queryMatters(owner, { action: "workResults", matterId: matter.matterId }),
      ).toEqual({ kind: "workResults", items: [] });
    }).pipe(Effect.provide(runtime)),
);
