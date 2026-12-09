import {
  CommandId,
  PositiveInt,
  ThreadId,
  BindingId,
  BotId,
  type RunAttemptId,
  type RunId,
} from "@exodus/contracts/protocol/identity";
import { CommandReceiptResultProofJson, OrchestrationV2Command } from "@exodus/contracts/execution";
import type { CommandEnvelope, CommandResultFor } from "@exodus/contracts/protocol/command";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { isActiveRun } from "../engine/policy/CommandPolicy.ts";
import { isProjectionStoreThreadNotFoundError } from "../engine/projection/errors.ts";
import type { ThreadManagementService } from "../engine/threads/ThreadManagementService.ts";
import type { CommandAdmission, PreconditionError } from "./CommandAdmission.ts";

type NativeQueueControl = Extract<
  OrchestrationV2Command,
  { type: "queue.resume" | "queue.clear" }
> & {
  readonly expectedPauseVersion: typeof PositiveInt.Type;
};
type NativeStopControl = Extract<OrchestrationV2Command, { type: "run.interrupt" }> & {
  readonly expectedVersion: RunAttemptId;
};
type NativeBindingControl = NativeQueueControl | NativeStopControl;
type NativeControlThreads = Pick<
  ThreadManagementService["Service"],
  "getThreadProjection" | "dispatch"
>;

const ControlTarget = Schema.Struct({ botId: BotId, bindingId: BindingId, threadId: ThreadId });
type ControlTarget = typeof ControlTarget.Type;
const ReservedControl = Schema.Struct({ command: OrchestrationV2Command, target: ControlTarget });
const decodeReservedControl = Schema.decodeUnknownEffect(ReservedControl);
const encodeReservedControl = Schema.encodeEffect(ReservedControl);
const decodeReceiptProof = Schema.decodeEffect(Schema.NullOr(CommandReceiptResultProofJson));

const invalidTarget = { _tag: "target_invalidated" } as const;
const internalFault = { _tag: "internal_fault" } as const;
const unavailable = { _tag: "configuration_unavailable" } as const;

const readNativeControlReceipt = Effect.fn("NativeBindingControl.readReceipt")(function* (
  sql: SqlClient.SqlClient,
  command: NativeBindingControl,
) {
  const [receipt] = yield* sql<{
    aggregateKind: string;
    aggregateId: string;
    commandType: string;
    status: string;
    proof: string | null;
  }>`
    SELECT aggregate_kind AS aggregateKind, aggregate_id AS aggregateId,
      command_type AS commandType, status, result_proof_json AS proof
    FROM orchestration_command_receipts WHERE command_id = ${command.commandId}
  `;
  if (receipt === undefined) return;
  if (
    receipt.aggregateKind !== "thread" ||
    receipt.aggregateId !== command.threadId ||
    receipt.commandType !== command.type ||
    (receipt.status !== "accepted" && receipt.status !== "rejected")
  ) {
    return yield* Effect.fail(internalFault);
  }
  const proof = yield* decodeReceiptProof(receipt.proof).pipe(Effect.mapError(() => internalFault));
  return { status: receipt.status, proof };
});

const validateNativeBindingControlTarget = Effect.fn("NativeBindingControl.validateTarget")(
  function* (threads: NativeControlThreads, command: NativeBindingControl) {
    const projection = yield* threads
      .getThreadProjection(command.threadId)
      .pipe(
        Effect.catch((error) =>
          error._tag === "OrchestratorProjectionError" &&
          isProjectionStoreThreadNotFoundError(error.cause)
            ? Effect.fail(invalidTarget)
            : Effect.undefined,
        ),
      );
    if (projection === undefined) return false;
    const { thread, runs, attempts } = projection;
    if (thread.deletedAt !== null) return yield* Effect.fail(invalidTarget);
    if (command.type === "run.interrupt") {
      const run = runs.find((candidate) => candidate.id === command.runId);
      if (run === undefined || !isActiveRun(run)) return yield* Effect.fail(invalidTarget);
      if (run.activeAttemptId !== command.expectedVersion) {
        return yield* Effect.fail({
          _tag: "version_conflict",
          expectedVersion: PositiveInt.make(
            attempts.find((attempt) => attempt.id === command.expectedVersion)?.attemptOrdinal ?? 1,
          ),
          actualVersion: PositiveInt.make(
            attempts.find((attempt) => attempt.id === run.activeAttemptId)?.attemptOrdinal ?? 1,
          ),
        } as const);
      }
      return true;
    }
    const pause = thread.queuePause;
    if (pause?.hold == null) return yield* Effect.fail(invalidTarget);
    if (pause.version !== command.expectedPauseVersion) {
      return yield* Effect.fail({
        _tag: "version_conflict",
        expectedVersion: command.expectedPauseVersion,
        actualVersion: PositiveInt.make(pause.version),
      } as const);
    }
    return true;
  },
);

type NativeReceipt = NonNullable<Effect.Success<ReturnType<typeof readNativeControlReceipt>>>;

function extractQueueControlProofResult(command: NativeQueueControl, recorded: NativeReceipt) {
  const { proof } = recorded;
  if (
    proof?.target.kind !== "thread" ||
    proof.target.threadId !== command.threadId ||
    proof.commandType !== command.type ||
    proof.pauseVersion !== command.expectedPauseVersion + 1
  )
    return;
  const { outcome, pauseVersion } = proof;
  if (command.type === "queue.resume" && outcome.kind === "resumed") {
    return { pauseVersion, resumedRunIds: outcome.resumedRunIds };
  }
  if (command.type === "queue.clear" && outcome.kind === "cleared") {
    return { pauseVersion, cancelledRunIds: outcome.cancelledRunIds };
  }
}

function isNativeBindingControl(command: OrchestrationV2Command): command is NativeBindingControl {
  return command.type === "run.interrupt"
    ? command.expectedVersion !== undefined
    : (command.type === "queue.resume" || command.type === "queue.clear") &&
        command.expectedPauseVersion !== undefined;
}

type ReadControlTarget = Effect.Effect<
  ControlTarget,
  PreconditionError | SqlError,
  SqlClient.SqlClient
>;
type NativeControlResult = ControlTarget &
  ({ readonly runId: RunId } | NonNullable<ReturnType<typeof extractQueueControlProofResult>>);

const executeReservedNativeBindingControl = Effect.fn("NativeBindingControl.executeReserved")(
  function* (
    sql: SqlClient.SqlClient,
    threads: NativeControlThreads,
    intent: Schema.Json,
    readTarget: ReadControlTarget,
  ): Effect.fn.Return<
    Effect.Effect<NativeControlResult, PreconditionError> | undefined,
    PreconditionError,
    SqlClient.SqlClient
  > {
    const { command, target } = yield* decodeReservedControl(intent).pipe(
      Effect.mapError(() => internalFault),
    );
    if (!isNativeBindingControl(command) || command.threadId !== target.threadId) {
      return yield* Effect.fail(internalFault);
    }
    // An accepted receipt is authoritative even if the binding or queue has since changed.
    const previous = yield* readNativeControlReceipt(sql, command).pipe(
      Effect.catchTags({ SqlError: () => Effect.succeed("unavailable" as const) }),
    );
    if (previous === "unavailable") return;
    let receipt = previous;
    if (receipt === undefined) {
      const live = yield* sql.withTransaction(readTarget).pipe(Effect.result);
      if (live._tag === "Failure") {
        if (live.failure._tag === "SqlError") return;
        return Effect.fail(live.failure);
      }
      const current = live.success;
      if (
        current.bindingId !== target.bindingId ||
        current.threadId !== target.threadId ||
        current.botId !== target.botId
      ) {
        return Effect.fail(invalidTarget);
      }
      const preflight = yield* validateNativeBindingControlTarget(threads, command).pipe(
        Effect.result,
      );
      if (preflight._tag === "Failure") return Effect.fail(preflight.failure);
      if (!preflight.success) return;
      yield* threads.dispatch(command).pipe(Effect.ignore);
      receipt = yield* readNativeControlReceipt(sql, command).pipe(
        Effect.catchTags({ SqlError: () => Effect.undefined }),
      );
    }
    if (receipt === undefined) return;
    if (receipt.status === "rejected") return Effect.fail(invalidTarget);
    const result =
      command.type === "run.interrupt"
        ? { runId: command.runId }
        : extractQueueControlProofResult(command, receipt);
    if (result !== undefined) return Effect.succeed({ ...target, ...result });
  },
);

export const admitNativeBindingControl = Effect.fn("NativeBindingControl.admit")(function* <
  E extends CommandEnvelope,
>(
  deps: {
    readonly sql: SqlClient.SqlClient;
    readonly admission: CommandAdmission["Service"];
    readonly threads: NativeControlThreads | undefined;
  },
  envelope: E,
  readTarget: ReadControlTarget,
  makeCommand: (threadId: ThreadId, commandId: CommandId) => NativeBindingControl,
  decodeResult: (
    value: unknown,
  ) => Effect.Effect<CommandResultFor<E["command"]>, Schema.SchemaError>,
  scope: { readonly forkConversationId: string } | { readonly roomId: string },
) {
  const {
    sql,
    threads,
    admission: { admitWithNativeControl },
  } = deps;
  if (threads === undefined || admitWithNativeControl === undefined) {
    return yield* Effect.fail(unavailable);
  }
  return yield* admitWithNativeControl(
    envelope,
    Effect.gen(function* () {
      const target = yield* readTarget;
      const command = makeCommand(
        target.threadId,
        CommandId.make(`server:exodus:binding-control:${uuidV4Unsafe()}`),
      );
      const intent = yield* encodeReservedControl({ target, command }).pipe(
        Effect.mapError(() => internalFault),
      );
      return {
        intent: intent as Schema.Json,
        nativeCommands: [{ commandId: command.commandId, messageId: null }],
      };
    }),
    Effect.fn("NativeBindingControl.settle")(function* (intent) {
      const settle = yield* executeReservedNativeBindingControl(sql, threads, intent, readTarget);
      if (settle === undefined) return;
      return settle.pipe(
        Effect.flatMap((value) => decodeResult({ ...scope, ...value })),
        Effect.map((value) => ({ value, changes: [] })),
        Effect.mapError((error) => (error._tag === "SchemaError" ? internalFault : error)),
      );
    }),
  );
});
