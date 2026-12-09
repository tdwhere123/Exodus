import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import {
  ForkClearQueueCommand,
  ForkClearQueueResult,
  ForkResumeQueueCommand,
  ForkResumeQueuePayload,
  ForkResumeQueueResult,
  ForkStopRunCommand,
  ForkStopRunPayload,
  ForkStopRunResult,
} from "@exodus/contracts/conversation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { admitNativeBindingControl } from "../../execution/binding/nativeBindingControl.ts";
import { readBotById } from "../../bot/identity/botStore.ts";
import { hasActiveProjectGrantInTx } from "../main/mainStore.ts";
import { readFailedNativeForkTransferInTx, readForkAndBindingInTx } from "./forkStore.ts";

export type ForkControlTag =
  | typeof ForkStopRunCommand
  | typeof ForkResumeQueueCommand
  | typeof ForkClearQueueCommand;

export type ForkControlDependencies = Parameters<typeof admitNativeBindingControl>[0];

const invalidTarget = { _tag: "target_invalidated" } as const;
const decodeStopPayload = Schema.decodeUnknownEffect(ForkStopRunPayload);
const decodeQueuePayload = Schema.decodeUnknownEffect(ForkResumeQueuePayload);
export const decodeForkStopRunResult = Schema.decodeUnknownEffect(ForkStopRunResult);
export const decodeForkResumeQueueResult = Schema.decodeUnknownEffect(ForkResumeQueueResult);
export const decodeForkClearQueueResult = Schema.decodeUnknownEffect(ForkClearQueueResult);

const resolveForkControlTarget = Effect.fn("ForkControl.resolveTarget")(function* (
  forkConversationId: ConversationId,
  stopping: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const loaded = yield* readForkAndBindingInTx(sql, forkConversationId).pipe(
    Effect.mapError((error) =>
      error._tag === "SqlError" ? error : ({ _tag: "internal_fault" } as const),
    ),
  );
  if (loaded === undefined) return yield* Effect.fail(invalidTarget);
  const { fork, binding } = loaded;
  if (fork.status !== "active" && !(stopping && fork.status === "pending_native_fork")) {
    return yield* Effect.fail(invalidTarget);
  }
  if (
    fork.mode === "native_fork" &&
    (yield* readFailedNativeForkTransferInTx(sql, binding.threadId)) !== undefined
  ) {
    return yield* Effect.fail(invalidTarget);
  }
  const bot = yield* readBotById(fork.botId).pipe(
    Effect.mapError((error) =>
      error._tag === "SqlError" ? error : ({ _tag: "internal_fault" } as const),
    ),
  );
  if (
    bot === undefined ||
    bot.deletionBarrierAt !== null ||
    (!stopping && bot.lifecycle !== "active")
  )
    return yield* Effect.fail(invalidTarget);
  if (!stopping) {
    if (fork.projectId !== null && !(yield* hasActiveProjectGrantInTx(bot.botId, fork.projectId))) {
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
    }
    if (binding.status !== "valid") return yield* Effect.fail(invalidTarget);
  }
  return { botId: bot.botId, bindingId: binding.bindingId, threadId: binding.threadId };
});

export const dispatchForkControl = Effect.fn("ForkControl.dispatch")(function* (
  deps: ForkControlDependencies,
  envelope: CommandEnvelope<ForkControlTag>,
) {
  const { forkConversationId } = envelope.payload;
  const scope = { forkConversationId };
  const readTarget = resolveForkControlTarget(
    forkConversationId,
    envelope.command === ForkStopRunCommand,
  );
  switch (envelope.command) {
    case ForkStopRunCommand: {
      const { runId, expectedVersion, reason } = yield* decodeStopPayload(envelope.payload).pipe(
        Effect.mapError(() => invalidTarget),
      );
      return yield* admitNativeBindingControl(
        deps,
        envelope,
        readTarget,
        (threadId, commandId) => ({
          type: "run.interrupt",
          threadId,
          commandId,
          runId,
          expectedVersion,
          ...(reason === undefined ? {} : { reason }),
        }),
        decodeForkStopRunResult,
        scope,
      );
    }
    case ForkResumeQueueCommand: {
      const { expectedPauseVersion } = yield* decodeQueuePayload(envelope.payload).pipe(
        Effect.mapError(() => invalidTarget),
      );
      return yield* admitNativeBindingControl(
        deps,
        envelope,
        readTarget,
        (threadId, commandId) => ({
          type: "queue.resume",
          threadId,
          commandId,
          expectedPauseVersion,
        }),
        decodeForkResumeQueueResult,
        scope,
      );
    }
    case ForkClearQueueCommand: {
      const { expectedPauseVersion } = yield* decodeQueuePayload(envelope.payload).pipe(
        Effect.mapError(() => invalidTarget),
      );
      return yield* admitNativeBindingControl(
        deps,
        envelope,
        readTarget,
        (threadId, commandId) => ({
          type: "queue.clear",
          threadId,
          commandId,
          expectedPauseVersion,
        }),
        decodeForkClearQueueResult,
        scope,
      );
    }
  }
});
