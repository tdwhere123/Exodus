import { expect, it } from "@effect/vitest";
import { ApproveProjectGrantRequestCommand } from "@exodus/contracts/access";
import {
  EntityVersion,
  ProjectGrantRequestId,
  ProviderInstanceId,
  RequestId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import { ManagedProjectFolders } from "../../../src/workspace/project/ManagedProjectFoldersTag.ts";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { decodePendingProjectGrantPayload } from "../../../src/access/project-grants/projectGrantRequestStore.ts";
import { CommandAdmission } from "../../../src/execution/binding/CommandAdmission.ts";
import { makeProjectGrantRequestDispatch } from "../../../src/composition/runtime/projectGrantRequestCommands.ts";
import {
  type NativeProjectOperation,
  checkNativeProjectAccess,
} from "../../../src/conversation/segment/nativeProjectAccess.ts";
import { requestBotProjectAccess } from "../../../src/conversation/segment/projectAccessRequest.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  grantProject,
  mainCaller,
  projectA,
  projectB,
  seedMainBot,
  seedWorker,
  workerCaller,
  revokeProject,
} from "../../access/session/Authorization.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";

it.effect(
  "authorizes powershell identically to bash, enforces Run tool ceiling, and prevents cross-tool once-approval reuse",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const other = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(path.join(cwd, "sub"));

      yield* Effect.gen(function* () {
        yield* seedMainBot();
        yield* grantProject("native-project-shell-read", { access: "read" });
        yield* sql`UPDATE exodus_execution_bindings SET cwd = ${cwd} WHERE binding_id = ${mainCaller.bindingId}`;
        const now = "2026-12-01T00:00:00.000Z";
        for (const [id, root] of [
          [projectA, cwd],
          [projectB, other],
        ] as const) {
          yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
            VALUES (${id}, 'native-shell', ${root}, '[]', ${now}, ${now})`;
        }

        const instanceId = ProviderInstanceId.make("pi");
        const psOnlyRun = RunId.make("run:native-access-ps-only");
        const bashOnlyRun = RunId.make("run:native-access-bash-only");
        const bothRun = RunId.make("run:native-access-both");

        yield* seedExecutionRun({
          runId: psOnlyRun,
          ordinal: 1,
          cwd,
          allowedToolIds: ["read", "write", "edit", "powershell"],
          modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        });
        yield* seedExecutionRun({
          runId: bashOnlyRun,
          ordinal: 2,
          cwd,
          allowedToolIds: ["read", "write", "edit", "bash"],
          modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        });
        yield* seedExecutionRun({
          runId: bothRun,
          ordinal: 3,
          cwd,
          allowedToolIds: ["read", "write", "edit", "bash", "powershell"],
          modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        });

        const decide = yield* makeProjectGrantRequestDispatch();

        // Preview parks a powershell request with exact tool identity and blocks bash cross-substitution.
        const psOp = {
          id: uuidV4Unsafe(),
          tool: "powershell",
          path: cwd,
          summary: "Get-Location",
        };
        const psPending = yield* checkNativeProjectAccess(mainCaller, bothRun, psOp, true);
        expect(psPending.status).toBe(202);
        if (psPending.status !== 202) return;

        const [storedRow] = yield* sql<{ readonly reason: string; readonly payload: string }>`
          SELECT reason, pending_payload_json AS payload
          FROM exodus_project_grant_requests
          WHERE request_id = ${psPending.requestId}
        `;
        expect(storedRow?.reason).toContain("powershell · " + cwd);
        const decoded = yield* decodePendingProjectGrantPayload(storedRow!.payload);
        expect(decoded.kind === "project_access" ? decoded.operation?.tool : undefined).toBe(
          "powershell",
        );

        const approvedPs = yield* decide({
          requestId: RequestId.make("approve-ps-once"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: ProjectGrantRequestId.make(psPending.requestId),
            expectedVersion: EntityVersion.make(1),
            access: "work",
            once: true,
          },
        });
        expect(approvedPs.outcome.kind).toBe("success");

        expect(
          yield* checkNativeProjectAccess(
            mainCaller,
            bothRun,
            { ...psOp, requestId: psPending.requestId },
            false,
          ),
        ).toEqual({ status: 200, root: cwd, once: true });

        // Replaying the approved powershell requestId as bash must fail even when the Run allows both.
        const crossToBash = yield* Effect.result(
          checkNativeProjectAccess(
            mainCaller,
            bothRun,
            { ...psOp, tool: "bash", requestId: psPending.requestId },
            false,
          ),
        );
        expect(Result.isFailure(crossToBash)).toBe(true);

        // Symmetrically, an approved bash once-request cannot be replayed as powershell.
        const bashOp = {
          id: uuidV4Unsafe(),
          tool: "bash",
          path: cwd,
          summary: "pwd",
        };
        const bashPending = yield* checkNativeProjectAccess(mainCaller, bothRun, bashOp, true);
        expect(bashPending.status).toBe(202);
        if (bashPending.status !== 202) return;
        const approvedBash = yield* decide({
          requestId: RequestId.make("approve-bash-once"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: ProjectGrantRequestId.make(bashPending.requestId),
            expectedVersion: EntityVersion.make(1),
            access: "work",
            once: true,
          },
        });
        expect(approvedBash.outcome.kind).toBe("success");
        const crossToPs = yield* Effect.result(
          checkNativeProjectAccess(
            mainCaller,
            bothRun,
            { ...bashOp, tool: "powershell", requestId: bashPending.requestId },
            false,
          ),
        );
        expect(Result.isFailure(crossToPs)).toBe(true);

        // With an active work grant, each Run authorizes only its exact frozen shell tool at cwd.
        yield* grantProject("native-project-shell-work", { access: "work", expectedVersion: 1 });
        expect(
          yield* checkNativeProjectAccess(
            mainCaller,
            psOnlyRun,
            { id: uuidV4Unsafe(), tool: "powershell", path: cwd },
            false,
          ),
        ).toEqual({ status: 200, root: cwd, once: false });

        for (const [runId, tool, targetPath] of [
          [psOnlyRun, "bash", cwd],
          [bashOnlyRun, "powershell", cwd],
          [psOnlyRun, "powershell", path.join(cwd, "sub")],
          [psOnlyRun, "powershell", other],
        ] as const) {
          const denied = yield* Effect.result(
            checkNativeProjectAccess(
              mainCaller,
              runId,
              { id: uuidV4Unsafe(), tool, path: targetPath },
              false,
            ),
          );
          expect(Result.isFailure(denied)).toBe(true);
        }
      }).pipe(Effect.provide(ServerConfig.layerTest(home, home)));
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "reconciles an in-flight project approval and keeps the local Worker's narrower ceiling",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const sql = yield* SqlClient.SqlClient;
      const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const other = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = yield* fs.makeTempDirectoryScoped();
      const file = path.join(cwd, "note.txt");
      yield* fs.writeFileString(file, "fixture");
      yield* fs.writeFileString(path.join(other, "other.txt"), "other fixture");
      yield* Effect.gen(function* () {
        yield* seedMainBot();
        yield* sql`UPDATE exodus_execution_bindings SET cwd = ${cwd}
        WHERE binding_id = ${mainCaller.bindingId}`;
        const now = "2026-12-01T00:00:00.000Z";
        for (const [id, root] of [
          [projectA, cwd],
          [projectB, other],
        ] as const) {
          yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
          VALUES (${id}, 'native-grant-race', ${root}, '[]', ${now}, ${now})`;
        }
        yield* grantProject("fixture-race-read", { access: "read" });
        const instanceId = ProviderInstanceId.make("pi");
        const runId = RunId.make("run:grant-race");
        const workerRunId = RunId.make("run:grant-race-worker");
        const modelSelection = { instanceId, model: "local/fixture", effort: "off" as const };
        yield* seedExecutionRun({
          runId,
          ordinal: 1,
          cwd,
          modelSelection,
          allowedToolIds: ["read", "write", "edit"],
        });
        const operation = (
          id: string,
          tool: string = "write",
          targetPath = file,
        ): NativeProjectOperation => ({
          id,
          tool,
          path: targetPath,
          summary: "Local synthetic note",
        });
        const check = (op: NativeProjectOperation, preview = true) =>
          checkNativeProjectAccess(mainCaller, runId, op, preview);
        const receiptCounts = Effect.gen(function* () {
          const [counts] = yield* sql<{
            readonly projectCards: number;
            readonly approvalReceipts: number;
            readonly requests: number;
          }>`SELECT
          (SELECT count(*) FROM exodus_project_grant_requests) AS projectCards,
          (SELECT count(*) FROM exodus_command_receipts WHERE command = ${ApproveProjectGrantRequestCommand}) AS approvalReceipts,
          (SELECT count(*) FROM exodus_command_receipts WHERE command = 'access.requestProjectAccess') AS requests`;
          return counts;
        });
        const first = yield* check(operation("first"));
        expect(first.status).toBe(202);
        if (first.status !== 202) return yield* Effect.die("Expected human folder approval");
        const decide = yield* makeProjectGrantRequestDispatch();
        const admission = yield* CommandAdmission;
        const approve = decide({
          requestId: RequestId.make("fixture-race-approve"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: first.requestId,
            expectedVersion: EntityVersion.make(1),
            access: "work",
          },
        }).pipe(
          Effect.tap((receipt) =>
            Effect.sync(() => {
              expect(receipt.outcome.kind).toBe("success");
            }),
          ),
          Effect.orDie,
        );
        // Inject the timing seam only. Real command admission commits the
        // already-requested human decision before the second request is written.
        const raced = yield* check(operation("second", "edit")).pipe(
          Effect.provideService(CommandAdmission, {
            ...admission,
            admitInternal: (request, write, authorize, prepare) =>
              Effect.andThen(approve, admission.admitInternal(request, write, authorize, prepare)),
          }),
        );
        expect(raced).toEqual({ status: 200, root: cwd, once: false });
        expect(yield* receiptCounts).toEqual({ projectCards: 1, approvalReceipts: 1, requests: 2 });
        expect(yield* check({ ...operation("first"), requestId: first.requestId }, false)).toEqual({
          status: 200,
          root: cwd,
          once: false,
        });
        expect(yield* check(operation("repeat", "edit"))).toEqual({
          status: 200,
          root: cwd,
          once: false,
        });

        const currentProjectRequest = (activeRunId: RunId) =>
          requestBotProjectAccess({
            caller: mainCaller,
            path: cwd,
            access: "work",
            reason: "Local synthetic note",
            operation: {
              ...operation("active-grant"),
              runId: activeRunId,
              bindingId: mainCaller.bindingId,
            },
          });
        expect((yield* currentProjectRequest(runId)).status).toBe("already_accessible");
        expect(
          Result.isFailure(
            yield* Effect.result(currentProjectRequest(RunId.make("run:unavailable-fixture"))),
          ),
        ).toBe(true);
        expect(yield* receiptCounts).toEqual({ projectCards: 1, approvalReceipts: 1, requests: 2 });

        // A synthetic assigned local Worker shares an already-work-authorized
        // project, but has its own narrower frozen tools and no new runtime mode.
        yield* seedWorker();
        yield* sql`UPDATE exodus_execution_bindings SET cwd = ${cwd}
        WHERE binding_id = ${workerCaller.bindingId}`;
        yield* seedExecutionRun({
          runId: workerRunId,
          ordinal: 1,
          caller: workerCaller,
          cwd,
          modelSelection,
          allowedToolIds: ["read", "write"],
        });
        const worker = (op: NativeProjectOperation, preview = true) =>
          checkNativeProjectAccess(workerCaller, workerRunId, op, preview);
        expect(yield* worker(operation("worker-read", "read"))).toEqual({
          status: 200,
          root: cwd,
          once: false,
        });
        expect(yield* worker(operation("worker-write"))).toEqual({
          status: 200,
          root: cwd,
          once: false,
        });
        expect(
          Result.isFailure(yield* Effect.result(worker(operation("worker-no-edit", "edit")))),
        ).toBe(true);
        expect(
          Result.isFailure(
            yield* Effect.result(
              worker(
                {
                  ...operation("first"),
                  requestId: first.requestId,
                },
                false,
              ),
            ),
          ),
        ).toBe(true);
        const outside = operation("expanded", "write", path.join(other, "other.txt"));
        expect(Result.isFailure(yield* Effect.result(worker(outside)))).toBe(true);
        expect(yield* receiptCounts).toEqual({ projectCards: 1, approvalReceipts: 1, requests: 2 });
        expect((yield* check(outside)).status).toBe(202);
        expect(yield* receiptCounts).toEqual({ projectCards: 2, approvalReceipts: 1, requests: 3 });

        yield* revokeProject("fixture-race-revoke", { expectedVersion: 2 });
        expect(
          Result.isFailure(yield* Effect.result(check(operation("after-revoke"), false))),
        ).toBe(true);
        expect(
          Result.isFailure(yield* Effect.result(worker(operation("worker-after-revoke"), false))),
        ).toBe(true);
        expect(
          Result.isFailure(
            yield* Effect.result(
              check(
                {
                  ...operation("first"),
                  requestId: first.requestId,
                },
                false,
              ),
            ),
          ),
        ).toBe(true);
        expect(yield* receiptCounts).toEqual({ projectCards: 2, approvalReceipts: 1, requests: 3 });
      }).pipe(Effect.provide(ServerConfig.layerTest(home, home)));
    }).pipe(Effect.provide(layer)),
);

it.effect("admits only the frozen personal Main's exact managed scratch file operation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sql = yield* SqlClient.SqlClient;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const home = yield* fs.makeTempDirectoryScoped();
    const cwd = path.join(root, "owned");
    const sibling = path.join(root, "sibling");
    yield* fs.makeDirectory(cwd);
    yield* fs.makeDirectory(sibling);
    const caller = { ...mainCaller, projectId: null };
    const runId = RunId.make("run:personal-scratch");
    const target = path.join(cwd, "note.txt");
    yield* seedMainBot();
    yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL, cwd = ${cwd}
      WHERE binding_id = ${caller.bindingId}`;
    yield* seedExecutionRun({
      caller,
      runId,
      ordinal: 1,
      cwd,
      allowedToolIds: ["read", "write", "edit", "bash", "powershell"],
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "local/fixture",
        effort: "off",
      },
    });
    yield* sql`UPDATE exodus_threads SET payload_json = json_set(payload_json,
      '$.projectId', json('null'), '$.workspace', json_object('kind','scratch'), '$.worktreePath', ${cwd})
      WHERE thread_id = ${caller.threadId}`;
    yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json,
      '$.workspaceIdentity.cwdSource', 'worktreePath') WHERE run_id = ${runId}`;
    const op = { id: uuidV4Unsafe(), tool: "write", path: target };
    const guard = (tool = "write", who = caller, targetPath = target) =>
      checkNativeProjectAccess(who, runId, { ...op, tool, path: targetPath }, false);
    yield* Effect.gen(function* () {
      expect(yield* guard()).toEqual({ status: 200, root: cwd, once: false });
      expect(yield* guard("edit")).toEqual({ status: 200, root: cwd, once: false });
      for (const kind of ["room_member", "bot_fork", "ephemeral_worker"] as const)
        expect(Result.isFailure(yield* Effect.result(guard("write", { ...caller, kind })))).toBe(
          true,
        );
      for (const shell of ["bash", "powershell"])
        expect(Result.isFailure(yield* Effect.result(guard(shell, caller, cwd)))).toBe(true);
      expect(
        Result.isFailure(
          yield* Effect.result(guard("write", caller, path.join(sibling, "note.txt"))),
        ),
      ).toBe(true);
      expect(
        Result.isFailure(yield* Effect.result(guard("write", caller, path.join(root, "note.txt")))),
      ).toBe(true);
      expect(
        Result.isFailure(
          yield* Effect.result(
            checkNativeProjectAccess(
              caller,
              runId,
              { ...op, requestId: ProjectGrantRequestId.make("request:no-scratch-reuse") },
              false,
            ),
          ),
        ),
      ).toBe(true);
      if (symlinksSupported) {
        const aliasParent = path.join(home, "ancestor-alias");
        yield* fs.symlink(path.dirname(root), aliasParent);
        const aliasRoot = path.join(aliasParent, path.basename(root));
        const withRoot = (scratchRoot: string) =>
          guard().pipe(
            Effect.provide(
              Layer.mock(ManagedProjectFolders)({
                scratchRoot: Effect.succeedSome(scratchRoot),
                namedProjectsRoot: home,
              }),
            ),
          );
        expect(yield* withRoot(aliasRoot)).toEqual({ status: 200, root: cwd, once: false });
        // A link for the root itself is not an approved ancestor alias.
        const leafLink = path.join(home, "root-link");
        yield* fs.symlink(root, leafLink);
        expect(Result.isFailure(yield* Effect.result(withRoot(leafLink)))).toBe(true);
        // Retargeting the alias cannot redirect the frozen canonical child.
        const newParent = path.join(home, "other-parent");
        yield* fs.makeDirectory(path.join(newParent, path.basename(root)), { recursive: true });
        yield* fs.remove(aliasParent);
        yield* fs.symlink(newParent, aliasParent);
        expect(Result.isFailure(yield* Effect.result(withRoot(aliasRoot)))).toBe(true);
        // A replaced child now points at a different directory; deny the
        // resolved target as well as the original path through the link.
        const saved = path.join(root, "saved");
        yield* fs.rename(cwd, saved);
        yield* fs.symlink(sibling, cwd);
        expect(Result.isFailure(yield* Effect.result(guard()))).toBe(true);
        expect(
          Result.isFailure(
            yield* Effect.result(guard("write", caller, path.join(sibling, "note.txt"))),
          ),
        ).toBe(true);
        yield* fs.remove(cwd);
        yield* fs.rename(saved, cwd);
        expect(yield* guard()).toEqual({ status: 200, root: cwd, once: false });
      }
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json,
        '$.workspaceIdentity.cwdSource', 'override') WHERE run_id = ${runId}`;
      expect(Result.isFailure(yield* Effect.result(guard()))).toBe(true);
      yield* sql`UPDATE exodus_execution_snapshots SET snapshot_json = json_set(snapshot_json,
        '$.workspaceIdentity.cwdSource', 'worktreePath', '$.allowedToolIds', json_array('read')) WHERE run_id = ${runId}`;
      expect(Result.isFailure(yield* Effect.result(guard()))).toBe(true);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ManagedProjectFolders)({
            scratchRoot: Effect.succeedSome(root),
            namedProjectsRoot: home,
          }),
          ServerConfig.layerTest(home, home),
        ),
      ),
    );
  }).pipe(Effect.provide(layer)),
);
