import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  BindingId,
  EntityVersion,
  PositiveInt,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { WorkLocationTarget } from "@exodus/contracts/workspace";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  insertBot,
  insertConversation,
  mainCaller,
  operatorPrincipal,
  projectA,
  projectB,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer, databaseLayer } from "../../execution/binding/Admission.testkit.ts";
import {
  insertMainBindingInTx,
  readCurrentMainBindingInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { makeWorkLocationCommands } from "../../../src/conversation/location/workLocationCommands.ts";
import { checkNativeToolWorkLocation } from "../../../src/workspace/location/nativeToolWorkLocation.ts";
import {
  checkWorkLocationOperationInTx,
  inspectWorkerWorkLocationInTx,
  readWorkLocationPolicyInTx,
  shellOperation,
} from "../../../src/workspace/location/workLocationPolicy.ts";

const { conversationId } = mainCaller;
const version = EntityVersion.make(1);
const confirmation = Schema.decodeUnknownSync(Schema.Struct({ confirmationId: Schema.String }));
const database = (path: string) => admissionLayer.pipe(Layer.provideMerge(databaseLayer(path)));

const seed = Effect.fn("WorkLocationTest.seed")(function* (root: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  const commands = yield* makeWorkLocationCommands();
  const bindings = [];
  for (const [index, projectId] of [projectA, projectB].entries()) {
    const cwd = `${root}/${index}`;
    yield* fs.makeDirectory(cwd);
    yield* sql`INSERT INTO exodus_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, ${projectId}, ${cwd}, '[]', '2026-12-20', '2026-12-20')`;
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id, project_id, status, access, revision, created_at, updated_at)
      VALUES (${botId}, ${projectId}, 'active', 'work', 1, '2026-12-20', '2026-12-20')`;
    const inserted = yield* insertMainBindingInTx({
      bindingId: BindingId.make(`binding:${index}`),
      conversationId,
      botId,
      cwd,
      threadId: ThreadId.make(`thread:${index}`),
      generation: PositiveInt.make(index + 1),
      projectId,
      now: "2026-12-20T00:00:00.000Z",
    });
    bindings.push(inserted.binding);
  }
  const [a, b] = bindings;
  assert(a && b);
  yield* sql.withTransaction(switchMainPointerInTx(a, undefined, "2026-12-20"));
  const lock = {
    action: "set_lock",
    requestId: RequestId.make("lock"),
    conversationId,
    expectedVersion: version,
    bindingId: a.bindingId,
    bindingVersion: a.version,
    locked: true,
  } as const;
  const receipt = yield* commands(lock, operatorPrincipal);
  assert("outcome" in receipt && receipt.outcome.kind === "success");
  const runId = RunId.make("run:worker-location");
  yield* sql`INSERT INTO exodus_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
    VALUES (${runId}, ${b.threadId}, 1, 'pi', 'running', '2026-12-20', '{"rootNodeId":"worker-root"}')`;
  const payload: StartWorkerPayload = {
    origin: {
      conversationId,
      bindingId: b.bindingId,
      messageId: null,
      initiator: { kind: "bot", botId },
      audience: { kind: "bot_private", botId },
    },
    responsibleBotId: botId,
    projectId: projectB,
    goal: "Prepare a report",
    completionCondition: "Report delivered",
    prompt: "Prepare the reviewed report.",
  };
  const target: WorkLocationTarget = yield* inspectWorkerWorkLocationInTx(
    conversationId,
    runId,
    payload,
  );
  const approve = (id: string, value = target, expectedVersion = EntityVersion.make(2)) =>
    commands(
      {
        action: "confirm",
        requestId: RequestId.make(id),
        conversationId,
        expectedVersion,
        target:
          value.action === "worker"
            ? {
                action: "worker",
                bindingId: value.bindingId,
                bindingVersion: value.bindingVersion,
                environmentId: value.environmentId,
                cwd: value.cwd,
                runId,
                payload,
              }
            : value,
      },
      operatorPrincipal,
    ).pipe(
      Effect.map((reply) => {
        assert("outcome" in reply && reply.outcome.kind === "success");
        return confirmation(reply.outcome.value).confirmationId;
      }),
    );
  return { a, b, commands, lock, target, approve, payload, runId };
});

it.effect(
  "persists the lock across connections and rejects a direct pointer switch without changing it",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const path = `${root}/state.sqlite`;
      yield* Effect.scoped(seed(root).pipe(Effect.provide(database(path))));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const policy = yield* readWorkLocationPolicyInTx(conversationId);
          assert.equal(policy.locked, 1);
          assert.equal(policy.version, 2);
          const before = yield* readCurrentMainBindingInTx(conversationId);
          assert(before);
          const [row] = yield* sql<{ bindingId: BindingId; cwd: string }>`
        SELECT binding_id AS bindingId, cwd FROM exodus_execution_bindings WHERE project_id = ${projectB}`;
          assert(row);
          // Deliberately bypass the UI and segment service; the persistence owner still refuses.
          const outcome = yield* Effect.result(
            sql.withTransaction(
              switchMainPointerInTx(
                {
                  ...before,
                  bindingId: row.bindingId,
                  cwd: row.cwd,
                },
                before,
                "2026-12-20",
              ),
            ),
          );
          assert(Result.isFailure(outcome));
          assert.deepEqual(yield* readCurrentMainBindingInTx(conversationId), before);
          yield* sql`DELETE FROM exodus_work_location_policies WHERE conversation_id = ${conversationId}`;
          assert(
            Result.isFailure(yield* Effect.result(readWorkLocationPolicyInTx(conversationId))),
          );
        }).pipe(Effect.provide(database(path))),
      );
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "allows a scoped write, requires an exact Worker approval and rolls consumption back with admission",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { a, commands, lock, target, approve } = yield* seed(root);
        yield* checkWorkLocationOperationInTx(conversationId, {
          ...target,
          action: "write",
          bindingId: a.bindingId,
          cwd: `${a.cwd}/new-file`,
        });
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target)),
            ),
          ),
        );
        assert(
          Result.isFailure(
            yield* Effect.result(
              commands(
                { ...lock, requestId: RequestId.make("forged"), expectedVersion: 2, locked: false },
                undefined,
              ),
            ),
          ),
        );
        const id = yield* approve("confirm");
        assert.equal(yield* approve("confirm"), id); // Receipt replay doesn't issue another grant.
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(
                checkWorkLocationOperationInTx(
                  conversationId,
                  { ...target, bindingId: a.bindingId, cwd: target.cwd },
                  id,
                ),
              ),
            ),
          ),
        ); // Confirmation cannot expand a project grant.
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(
                checkWorkLocationOperationInTx(
                  conversationId,
                  { ...target, operationId: "other-operation" },
                  id,
                ),
              ),
            ),
          ),
        );
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(
                checkWorkLocationOperationInTx(
                  conversationId,
                  { ...target, action: "execute" },
                  id,
                ),
              ),
            ),
          ),
        );
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(
                checkWorkLocationOperationInTx(
                  conversationId,
                  { ...target, operation: "different contents" },
                  id,
                ),
              ),
            ),
          ),
        );
        yield* Effect.result(
          sql.withTransaction(
            Effect.gen(function* () {
              yield* checkWorkLocationOperationInTx(conversationId, target, id);
              return yield* Effect.fail("operation rejected");
            }),
          ),
        );
        yield* sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target, id));
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target, id)),
            ),
          ),
        );
        assert.equal((yield* readWorkLocationPolicyInTx(conversationId)).locked, 1);
      }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("resolves aliases before checking the scope and cannot approve a symlink escape", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { a, b, target, commands, payload, runId } = yield* seed(root);
      yield* fs.symlink(b.cwd, `${a.cwd}/alias`);
      const escaped = { ...target, bindingId: a.bindingId, cwd: `${a.cwd}/alias/new-file` };
      assert(
        Result.isFailure(
          yield* Effect.result(
            sql.withTransaction(checkWorkLocationOperationInTx(conversationId, escaped)),
          ),
        ),
      );
      const rejected = yield* commands(
        {
          action: "confirm",
          requestId: RequestId.make("escape"),
          conversationId,
          expectedVersion: EntityVersion.make(2),
          target: {
            action: "worker",
            bindingId: escaped.bindingId,
            bindingVersion: escaped.bindingVersion,
            environmentId: escaped.environmentId,
            cwd: escaped.cwd,
            runId,
            payload,
          },
        },
        operatorPrincipal,
      );
      assert("outcome" in rejected && rejected.outcome.kind === "error");
      assert.equal(rejected.outcome.error._tag, "permission_denied");
      const [count] = yield* sql<{
        total: number;
      }>`SELECT COUNT(*) AS total FROM exodus_work_location_confirmations`;
      assert.equal(count?.total, 0);
    }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects stale target, expired confirmation, revoked grant, changed lock and unknown host",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { commands, lock, target, approve } = yield* seed(root);
        const id = yield* approve("confirm");
        const rejected = (value = target) =>
          Effect.result(
            sql.withTransaction(checkWorkLocationOperationInTx(conversationId, value, id)),
          );
        assert(Result.isFailure(yield* rejected({ ...target, environmentId: "remote" })));
        assert(
          Result.isFailure(yield* rejected({ ...target, bindingVersion: EntityVersion.make(2) })),
        );
        yield* sql`UPDATE exodus_work_location_confirmations SET expires_at = '2000-01-01' WHERE confirmation_id = ${id}`;
        assert(Result.isFailure(yield* rejected()));
        const freshId = yield* approve("fresh");
        yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1 WHERE project_id = ${projectB}`;
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target, freshId)),
            ),
          ),
        );
        yield* sql`UPDATE exodus_bot_project_grants SET status = 'active', revision = revision + 1 WHERE project_id = ${projectB}`;
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target, freshId)),
            ),
          ),
        );
        const latest = yield* approve("latest");
        yield* commands(
          { ...lock, requestId: RequestId.make("unlock"), expectedVersion: 2, locked: false },
          operatorPrincipal,
        );
        yield* commands(
          { ...lock, requestId: RequestId.make("relock"), expectedVersion: 3 },
          operatorPrincipal,
        );
        assert(
          Result.isFailure(
            yield* Effect.result(
              sql.withTransaction(checkWorkLocationOperationInTx(conversationId, target, latest)),
            ),
          ),
        );
      }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "binds a locked file approval to one native invocation through open and verification",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const { b, commands } = yield* seed(root);
        const runId = RunId.make("run:approved-file");
        const execution = { runId, bindingId: b.bindingId, bindingGeneration: b.generation };
        const path = `${b.cwd}/missing/sub/reviewed.txt`;
        const file = { toolCallId: "write-1", inputSha256: "e".repeat(64), resourceId: "handle-1" };
        const target = {
          action: "write",
          tool: "write",
          runId,
          toolCallId: file.toolCallId,
          inputSha256: file.inputSha256,
          bindingId: b.bindingId,
          bindingVersion: b.version,
          environmentId: "local",
          cwd: path,
        };
        const approve = (id: string) =>
          commands(
            {
              action: "confirm",
              requestId: RequestId.make(id),
              conversationId,
              expectedVersion: 2,
              target,
            },
            operatorPrincipal,
          );
        const check = (
          phase: "preview" | "open" | "verify",
          overrides: Partial<typeof file> = {},
          tool = "write",
          actual = path,
        ) =>
          checkNativeToolWorkLocation(execution, {
            tool,
            path: actual,
            file: { ...file, ...overrides, phase },
          });
        assert(Result.isFailure(yield* Effect.result(check("open"))));
        const reply = yield* approve("file-confirm");
        assert("outcome" in reply && reply.outcome.kind === "success");
        yield* check("preview", { resourceId: "preview" });
        assert(Result.isFailure(yield* Effect.result(check("verify"))));
        assert(
          Result.isFailure(yield* Effect.result(check("open", { inputSha256: "a".repeat(64) }))),
        );
        assert(Result.isFailure(yield* Effect.result(check("open", { toolCallId: "write-2" }))));
        assert(Result.isFailure(yield* Effect.result(check("open", {}, "edit"))));
        assert(Result.isFailure(yield* Effect.result(check("open", {}, "write", path + ".other"))));
        yield* check("open");
        yield* check("verify");
        yield* fs.makeDirectory(`${b.cwd}/missing`);
        yield* check("verify");
        yield* fs.makeDirectory(`${b.cwd}/missing/sub`);
        yield* check("verify");
        assert(
          Result.isFailure(
            yield* Effect.result(check("verify", {}, "write", `${b.cwd}/missing/other`)),
          ),
        );
        assert(Result.isFailure(yield* Effect.result(check("open"))));
        assert(Result.isFailure(yield* Effect.result(check("verify", { resourceId: "handle-2" }))));
        const duplicate = yield* approve("duplicate-file-confirm");
        assert("outcome" in duplicate && duplicate.outcome.kind === "error");
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked' WHERE project_id = ${projectB}`;
        assert(Result.isFailure(yield* Effect.result(check("verify"))));
      }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("binds human shell consent to one run, exact command, and one admitted process", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* Effect.gen(function* () {
      const { b, commands } = yield* seed(root);
      const runId = RunId.make("run:approved-shell");
      const execution = { runId, bindingId: b.bindingId, bindingGeneration: b.generation };
      const target = {
        bindingId: b.bindingId,
        bindingVersion: b.version,
        cwd: b.cwd,
        environmentId: "local",
        action: "execute",
        runId,
        toolCallId: "call-1",
        command: "echo reviewed\n",
      };
      const approve = (id: string) =>
        commands(
          {
            action: "confirm",
            requestId: RequestId.make(id),
            conversationId,
            expectedVersion: 2,
            target,
          },
          operatorPrincipal,
        );
      const check = (
        phase: "reserve" | "launch" | "confirm" | "renew",
        resourceId = "process-1",
        command = target.command,
        actor = execution,
      ) =>
        checkNativeToolWorkLocation(actor, {
          tool: "bash",
          shell: {
            phase,
            resourceId,
            toolCallId: target.toolCallId,
            cwd: target.cwd,
            command,
          },
        });
      assert(Result.isFailure(yield* Effect.result(check("reserve"))));
      const receipt = yield* approve("approve-shell");
      assert("outcome" in receipt && receipt.outcome.kind === "success");
      yield* check("reserve", "client-nonce");
      yield* check("launch");
      assert(
        Result.isFailure(
          yield* Effect.result(check("confirm", "process-1", target.command.trim())),
        ),
      );
      assert(
        Result.isFailure(
          yield* Effect.result(
            check("confirm", "process-1", target.command, {
              ...execution,
              runId: RunId.make("run:other"),
            }),
          ),
        ),
      );
      assert(Result.isFailure(yield* Effect.result(check("renew"))));
      yield* check("confirm");
      yield* check("renew");
      assert(Result.isFailure(yield* Effect.result(check("renew", "other-process"))));
      assert(Result.isFailure(yield* Effect.result(check("confirm"))));
      assert(Result.isFailure(yield* Effect.result(check("reserve"))));
      const replay = yield* approve("approve-shell");
      assert.deepEqual(replay, receipt);
      assert(Result.isFailure(yield* Effect.result(check("confirm", "other-process"))));
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_bot_project_grants SET status = 'revoked' WHERE project_id = ${projectB}`;
      assert(Result.isFailure(yield* Effect.result(check("renew"))));
    }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "preserves shell tool identity in work-location confirmations and blocks bash/powershell substitution",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const { b, commands } = yield* seed(root);
        const sql = yield* SqlClient.SqlClient;
        const runId = RunId.make("run:approved-powershell");
        const execution = { runId, bindingId: b.bindingId, bindingGeneration: b.generation };
        const command = "Get-Location\n";
        assert.deepEqual(shellOperation(runId, "legacy-call", command), {
          operationId: JSON.stringify([runId, "legacy-call"]),
          operation: JSON.stringify(["bash", command]),
        });
        assert.deepEqual(shellOperation(runId, "ps-call", command, "powershell"), {
          operationId: JSON.stringify([runId, "ps-call"]),
          operation: JSON.stringify(["powershell", command]),
        });

        const psOp = shellOperation(runId, "ps-call", command, "powershell");
        const canonicalCwd = yield* fs.realPath(b.cwd);
        yield* sql`
          INSERT INTO exodus_work_location_confirmations
            (confirmation_id, conversation_id, lock_version, binding_id, binding_version,
             grant_revision, environment_id, canonical_cwd, action, operation_id, operation, expires_at, approved_by)
          VALUES ('confirm-ps-1', ${conversationId}, 2, ${b.bindingId}, ${b.version},
            1, 'local', ${canonicalCwd}, 'execute', ${psOp.operationId}, ${psOp.operation},
            strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'), ${operatorPrincipal.subject})
        `;
        const checkPs = (
          tool: string,
          phase: "reserve" | "launch" | "confirm" | "renew",
          shellTool?: "bash" | "powershell",
          resourceId = "ps-process-1",
          toolCallId = "ps-call",
        ) =>
          checkNativeToolWorkLocation(execution, {
            tool,
            shell: {
              ...(shellTool === undefined ? {} : { tool: shellTool }),
              phase,
              resourceId,
              toolCallId,
              cwd: b.cwd,
              command,
            },
          });

        // A powershell confirmation cannot be consumed or reserved by bash or omitted shell.tool.
        assert(Result.isFailure(yield* Effect.result(checkPs("bash", "reserve", "bash"))));
        assert(Result.isFailure(yield* Effect.result(checkPs("bash", "reserve", undefined))));
        assert(Result.isFailure(yield* Effect.result(checkPs("powershell", "reserve", undefined))));
        assert(Result.isFailure(yield* Effect.result(checkPs("powershell", "reserve", "bash"))));
        assert(Result.isFailure(yield* Effect.result(checkPs("bash", "reserve", "powershell"))));

        yield* checkPs("powershell", "reserve", "powershell", "ps-nonce");
        yield* checkPs("powershell", "launch", "powershell");
        yield* checkPs("powershell", "confirm", "powershell");
        yield* checkPs("powershell", "renew", "powershell");
        assert(Result.isFailure(yield* Effect.result(checkPs("bash", "renew", "bash"))));
        assert(Result.isFailure(yield* Effect.result(checkPs("bash", "renew", undefined))));
        assert(
          Result.isFailure(yield* Effect.result(checkPs("powershell", "confirm", "powershell"))),
        );

        // Symmetrically, a bash confirmation cannot be used for powershell.
        const bashReceipt = yield* commands(
          {
            action: "confirm",
            requestId: RequestId.make("approve-bash-only"),
            conversationId,
            expectedVersion: 2,
            target: {
              bindingId: b.bindingId,
              bindingVersion: b.version,
              cwd: b.cwd,
              environmentId: "local",
              action: "execute",
              runId,
              toolCallId: "bash-call",
              command,
            },
          },
          operatorPrincipal,
        );
        assert("outcome" in bashReceipt && bashReceipt.outcome.kind === "success");
        assert(
          Result.isFailure(
            yield* Effect.result(
              checkPs("powershell", "reserve", "powershell", "b-1", "bash-call"),
            ),
          ),
        );
        yield* checkPs("bash", "reserve", undefined, "b-1", "bash-call");
        yield* checkPs("bash", "launch", "bash", "b-1", "bash-call");
        yield* checkPs("bash", "confirm", "bash", "b-1", "bash-call");
        yield* checkPs("bash", "renew", "bash", "b-1", "bash-call");
        assert(
          Result.isFailure(
            yield* Effect.result(checkPs("powershell", "renew", "powershell", "b-1", "bash-call")),
          ),
        );
      }).pipe(Effect.provide(database(`${root}/state.sqlite`)));
    }).pipe(Effect.provide(NodeServices.layer)),
);
