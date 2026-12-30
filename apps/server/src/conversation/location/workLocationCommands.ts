import { WorkLocationRequest } from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

import {
  isVerifiedHumanOperatePrincipal,
  isVerifiedHumanPrincipal,
  type VerifiedHumanPrincipal,
} from "../../access/session/HumanPrincipal.ts";
import { CommandAdmission } from "../../execution/binding/CommandAdmission.ts";
import {
  canonicalLocalWorkLocation,
  fileOperation,
  inspectWorkLocationTargetInTx,
  inspectWorkerWorkLocationInTx,
  readWorkLocationPolicyInTx,
  shellOperation,
} from "../../workspace/location/workLocationPolicy.ts";

const denied = { _tag: "permission_denied" } as const;
const invalid = { _tag: "target_invalidated" } as const;
const decode = Schema.decodeUnknownEffect(WorkLocationRequest, { onExcessProperty: "error" });

const inspectConfirmationTargetInTx = Effect.fn("WorkLocationCommands.inspectConfirmation")(
  function* (request: Extract<WorkLocationRequest, { action: "confirm" }>, lockVersion: number) {
    const sql = yield* SqlClient.SqlClient;
    const input = request.target;
    const target =
      input.action === "worker"
        ? yield* inspectWorkerWorkLocationInTx(request.conversationId, input.runId, input.payload)
        : yield* inspectWorkLocationTargetInTx(
            request.conversationId,
            input.action === "execute"
              ? {
                  ...input,
                  ...shellOperation(input.runId, input.toolCallId, input.command, input.tool),
                }
              : {
                  ...input,
                  ...fileOperation(input.runId, input.toolCallId, input.tool, input.inputSha256),
                },
          );
    if (
      input.action === "worker" &&
      (input.bindingId !== target.bindingId ||
        input.bindingVersion !== target.bindingVersion ||
        input.environmentId !== target.environmentId ||
        (yield* canonicalLocalWorkLocation(input.cwd)) !== target.canonicalCwd)
    )
      return yield* Effect.fail(denied);
    if (Buffer.byteLength(target.operation) > 16384) return yield* Effect.fail(invalid);
    const [prior] = yield* sql`SELECT 1 FROM exodus_work_location_confirmations
      WHERE conversation_id = ${request.conversationId}
        AND action = ${input.action} AND operation_id = ${target.operationId}
        AND (
          (lock_version = ${lockVersion}
            AND (consumed_at IS NOT NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')))
          OR (action = 'worker' AND consumed_at IS NOT NULL)
        )`;
    if (prior) return yield* Effect.fail(invalid);
    return target;
  },
);

export const makeWorkLocationCommands = Effect.fn("WorkLocationCommands.make")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const admission = yield* CommandAdmission;
  const fs = yield* Effect.serviceOption(FileSystem.FileSystem);
  const path = yield* Effect.serviceOption(Path.Path);

  const write = Effect.fn("WorkLocationCommands.write")(function* (
    request: Exclude<WorkLocationRequest, { action: "read" }>,
    principal: VerifiedHumanPrincipal,
  ) {
    const policy = yield* readWorkLocationPolicyInTx(request.conversationId);
    if (policy.version !== request.expectedVersion)
      return yield* Effect.fail({
        _tag: "version_conflict",
        expectedVersion: request.expectedVersion,
        actualVersion: policy.version,
      } as const);
    if (request.action === "set_lock") {
      const [binding] = yield* sql<{ cwd: string; environmentId: string }>`
        SELECT b.cwd, b.environment_id AS environmentId FROM exodus_execution_bindings b
        JOIN exodus_current_bindings c ON c.binding_id = b.binding_id
        JOIN exodus_bots bot ON bot.bot_id = b.bot_id AND bot.lifecycle = 'active'
        WHERE b.binding_id = ${request.bindingId} AND b.conversation_id = ${request.conversationId}
          AND b.version = ${request.bindingVersion} AND b.status = 'valid'
      `;
      if (!binding || binding.environmentId !== "local") return yield* Effect.fail(invalid);
      const canonical = request.locked ? yield* canonicalLocalWorkLocation(binding.cwd) : null;
      yield* sql`
        UPDATE exodus_work_location_policies SET version = version + 1,
          locked = ${request.locked ? 1 : 0},
          environment_id = ${request.locked ? binding.environmentId : null}, canonical_cwd = ${canonical}
        WHERE conversation_id = ${request.conversationId} AND version = ${request.expectedVersion}
      `;
      const value: Schema.Json = {
        version: policy.version + 1,
        locked: request.locked,
        environmentId: request.locked ? binding.environmentId : null,
        canonicalCwd: canonical,
      };
      return { value, changes: [], effects: [] };
    }
    if (policy.locked === 0) return yield* Effect.fail(invalid);
    const target = yield* inspectConfirmationTargetInTx(request, policy.version);
    const confirmationId = uuidV4Unsafe();
    yield* sql`
      INSERT INTO exodus_work_location_confirmations
        (confirmation_id, conversation_id, lock_version, binding_id, binding_version,
         grant_revision, environment_id, canonical_cwd, action, operation_id, operation, expires_at, approved_by)
      VALUES (${confirmationId}, ${request.conversationId}, ${policy.version}, ${target.bindingId},
        ${target.bindingVersion}, ${target.grantRevision}, ${target.environmentId}, ${target.canonicalCwd},
        ${target.action}, ${target.operationId}, ${target.operation}, strftime('%Y-%m-%dT%H:%M:%fZ','now','+5 minutes'),
        ${principal.subject})
    `;
    const value: Schema.Json = {
      confirmationId,
      lockVersion: policy.version,
      target: {
        ...request.target,
        cwd: target.canonicalCwd,
      },
    };
    return { value, changes: [], effects: [] };
  });

  return Effect.fn("WorkLocationCommands.run")(function* (
    input: unknown,
    principal: VerifiedHumanPrincipal | undefined,
  ) {
    const request = yield* decode(input).pipe(Effect.mapError(() => invalid));
    if (!isVerifiedHumanPrincipal(principal)) return yield* Effect.fail(denied);
    if (request.action === "read")
      return yield* readWorkLocationPolicyInTx(request.conversationId).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.map((policy) => ({ ...policy, locked: policy.locked === 1 })),
      );
    if (!isVerifiedHumanOperatePrincipal(principal)) return yield* Effect.fail(denied);
    let operation = write(request, principal);
    if (Option.isSome(fs))
      operation = operation.pipe(Effect.provideService(FileSystem.FileSystem, fs.value));
    if (Option.isSome(path))
      operation = operation.pipe(Effect.provideService(Path.Path, path.value));
    // Admission owns request fingerprints, replay and rollback. No parallel receipt store.
    return yield* admission.admitInternal(
      {
        requestId: request.requestId,
        command: `work_location.${request.action}`,
        expectedVersion: request.expectedVersion,
        payload: request,
        encodeValue: Schema.encodeEffect(Schema.Json),
      },
      operation,
      Effect.gen(function* () {
        if (!isVerifiedHumanOperatePrincipal(principal)) return yield* Effect.fail(denied);
      }),
    );
  });
});
