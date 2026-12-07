import {
  ForkSendMessageCommand,
  MainSendCommand,
  RoomSendMessageCommand,
} from "@exodus/contracts/conversation";
import type { CommandError, CommandReceipt } from "@exodus/contracts/protocol/command";
import { RequestId, RoomId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { MainQuestionContinuationBinding } from "../../execution/binding/mainQuestionContinuation.ts";
import { RoomDeliveryDispatch } from "../../composition/runtime/CommandDispatch.ts";
import { ForkService } from "../../conversation/fork/forkService.ts";
import { ExodusRuntimeAdapter } from "../../conversation/main/ExodusRuntimeAdapter.ts";
import type {
  OrchestrationEffectV2,
  OrchestrationEffectRequestV2,
} from "../../execution/engine/journal/EffectOutbox.ts";
import {
  findViewById,
  isRoomMemberActive,
  readBotState,
  readCallerFromBinding,
  readConversationState,
  readProjectGrantStatus,
} from "./richContentStore.ts";

export type ClaimedRichContinuationEffect = Omit<OrchestrationEffectV2, "request"> & {
  readonly request: Extract<
    OrchestrationEffectRequestV2,
    { readonly type: "exodus.rich.continue" | "exodus.main-question.continue" }
  >;
};

export class RichContinuationScopeLost extends Schema.TaggedError<RichContinuationScopeLost>()(
  "RichContinuationScopeLost",
  {},
) {}

export const makeRichContinuationDispatch = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const main = yield* ExodusRuntimeAdapter;
  const room = yield* RoomDeliveryDispatch;
  const fork = yield* ForkService;

  return Effect.fn("RichContent.dispatchContinuation")(function* (
    effect: ClaimedRichContinuationEffect,
  ) {
    const { request } = effect;
    const stale = () => Effect.fail(new RichContinuationScopeLost());
    if (request.type === "exodus.main-question.continue") {
      const target = yield* Effect.gen(function* () {
        const binding = yield* readCallerFromBinding(request.bindingId);
        if (
          binding?.status !== "valid" ||
          binding.caller.generation !== request.bindingGeneration ||
          binding.caller.threadId !== effect.threadId ||
          binding.caller.kind !== "bot_main"
        )
          return yield* stale();
        const [answered] = yield* sql`
          SELECT 1 FROM orchestration_v2_projection_runtime_requests
          WHERE thread_id = ${effect.threadId} AND runtime_request_id = ${request.requestId}
            AND kind = 'user_input' AND status = 'resolved'
            AND json_extract(payload_json, '$.responseCapability.type') = 'message'
            AND json_extract(payload_json, '$.answeredBy.kind') = 'user'
        `;
        if (answered === undefined) return yield* stale();
        return binding.caller;
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
      const receipt = yield* main
        .dispatchMainCommand({
          command: MainSendCommand,
          requestId: RequestId.make(effect.id),
          expectedVersion: null,
          payload: { botId: target.botId, text: request.text },
        })
        .pipe(
          Effect.provideService(MainQuestionContinuationBinding, {
            bindingId: request.bindingId,
            generation: request.bindingGeneration,
            threadId: effect.threadId,
          }),
        );
      if (receipt.outcome.kind !== "success") return yield* Effect.fail(receipt.outcome.error);
      return;
    }
    const target = yield* Effect.gen(function* () {
      const view = yield* findViewById(request.viewId);
      const binding = yield* readCallerFromBinding(request.bindingId);
      if (
        view?.status !== "active" ||
        view.sourceVersion !== request.sourceVersion ||
        view.author.originBindingId !== request.bindingId ||
        binding?.status !== "valid" ||
        binding.caller.generation !== request.bindingGeneration ||
        binding.caller.threadId !== effect.threadId ||
        binding.caller.conversationId !== view.conversationId ||
        binding.caller.projectId !== view.projectId ||
        view.workItemId !== null ||
        (view.author.kind === "bot" && binding.caller.botId !== view.author.botId)
      )
        return yield* stale();
      const { caller } = binding;
      const bot = yield* readBotState(caller.botId);
      if (bot?.lifecycle !== "active" || bot.deletionBarrierAt !== null) return yield* stale();
      if (
        caller.projectId !== null &&
        (yield* readProjectGrantStatus(caller.botId, caller.projectId)) !== "active"
      )
        return yield* stale();
      const conversation = yield* readConversationState(view.conversationId);
      if (conversation === undefined) return yield* stale();
      if (
        caller.kind === "bot_main" &&
        conversation.kind === "main" &&
        conversation.botId === caller.botId &&
        view.roomId === null
      )
        return { kind: "main", botId: caller.botId } as const;
      if (
        caller.kind === "bot_fork" &&
        conversation.kind === "fork" &&
        conversation.botId === caller.botId &&
        view.roomId === null
      )
        return { kind: "fork", conversationId: caller.conversationId } as const;
      if (
        caller.kind === "room_member" &&
        conversation.kind === "room" &&
        conversation.roomId !== null &&
        conversation.roomId === view.roomId
      ) {
        const roomId = RoomId.make(conversation.roomId);
        if (yield* isRoomMemberActive(roomId, caller.botId)) {
          return { kind: "room", roomId, botId: caller.botId } as const;
        }
      }
      return yield* stale();
    }).pipe(Effect.provideService(SqlClient.SqlClient, sql));

    // Command admission owns the user message, queue state and native dispatch.
    // Stable across retries and restarts, not derived from the caller's RPC ID.
    const requestId = RequestId.make(effect.id);
    const text = request.text;
    const send: Effect.Effect<CommandReceipt, CommandError> =
      target.kind === "main"
        ? main.dispatchMainCommand({
            command: MainSendCommand,
            requestId,
            expectedVersion: null,
            payload: { botId: target.botId, text },
          })
        : target.kind === "fork"
          ? fork.dispatch({
              command: ForkSendMessageCommand,
              requestId,
              payload: { forkConversationId: target.conversationId, text },
            })
          : room.dispatch({
              command: RoomSendMessageCommand,
              requestId,
              payload: {
                roomId: target.roomId,
                text,
                mentions: [{ kind: "bot", botId: target.botId }],
              },
            });
    const receipt = yield* send;
    if (receipt.outcome.kind !== "success") return yield* Effect.fail(receipt.outcome.error);
  });
});
