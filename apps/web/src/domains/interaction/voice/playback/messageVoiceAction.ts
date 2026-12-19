import {
  cancelEnvironmentSpeechSynthesis,
  synthesizeEnvironmentSpeech,
} from "@exodus/client-runtime/content";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import type {
  BindingId,
  ConversationId,
  EnvironmentId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { useBindingOwner } from "~/environments/exodus";
import { useEnvironmentScope, usePreparedConnection } from "~/environments/access";
import { runEnvironmentSpeech } from "../capture/runEnvironmentSpeech";
import { createElement } from "react";
import { makeVoiceRunScope } from "../session/voiceRunStop";
import type { ReadAloudSource } from "./messageReadAloud";
import { MessageReadAloudButton } from "./MessageReadAloudButton";

export function ConnectedMessageReadAloud({
  environmentId,
  bindingId,
  conversationId,
  threadId,
  generation,
  runId,
  text,
  visible,
}: {
  readonly environmentId: EnvironmentId;
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly runId: RunId | null;
  readonly text: string;
  readonly visible: boolean;
}) {
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { binding, bot } = useBindingOwner(environmentId, bindingId);

  const scope =
    binding?.generation === generation
      ? makeVoiceRunScope(environmentId, conversationId, binding, threadId)
      : null;
  const botId = bot?.lifecycle === "active" && bot.voiceProfile ? bot.botId : null;
  if (!canOperate || !prepared || botId === null) return null;
  const voiceSource: ReadAloudSource = {
    owner: { connection: prepared, botId, text },
    synthesize: (requestId, signal) =>
      runEnvironmentSpeech(
        synthesizeEnvironmentSpeech(prepared, { botId, requestId, text }, () => !signal.aborted),
        { signal },
      ),
    cancel: (requestId) =>
      runEnvironmentSpeech(cancelEnvironmentSpeechSynthesis(prepared, requestId)),
  };

  return createElement(MessageReadAloudButton, {
    visible,
    source: voiceSource,
    runStop: scope !== null && runId !== null ? { scope, runId } : undefined,
  });
}
