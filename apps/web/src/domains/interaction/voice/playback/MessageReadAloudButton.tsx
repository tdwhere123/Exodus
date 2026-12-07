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
import { T } from "gt-react";
import { useLayoutEffect, useMemo, useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { useExodusDomainProjection } from "~/state/exodus";
import { useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { Play, Square } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

import { runEnvironmentSpeech } from "../capture/runEnvironmentSpeech";
import { makeVoiceRunScope, voiceRunScopeKey, type VoiceRunStop } from "../session/voiceRunStop";
import {
  createMessageReadAloud,
  type ReadAloudSource,
  type ReadAloudState,
} from "./messageReadAloud";

export function MessageReadAloudButton({
  source,
  visible,
  runStop,
}: {
  readonly runStop?: VoiceRunStop | undefined;
  readonly source: ReadAloudSource;
  readonly visible: boolean;
}) {
  const [state, setState] = useState<ReadAloudState>("idle");
  const [playback] = useState(() => createMessageReadAloud(setState));

  const ownerKey = voiceRunScopeKey(runStop?.scope ?? null);
  const runId = runStop?.runId;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the speaker and request outlive the DOM node unless explicitly stopped on teardown
  useLayoutEffect(() => {
    if (!visible) playback.stop();
    return playback.stop;
  }, [playback, visible, source, ownerKey, runId]);

  const active = state === "preparing" || state === "playing";
  if (!visible) return null;
  return (
    <div className="flex items-center gap-2 text-(length:--ex-text-caption)">
      <InlineButton
        data-slot="message-read-aloud"
        tone="muted"
        onClick={() => (active ? playback.stop() : void playback.start(randomUUID(), source, runStop))}
      >
        {active ? <Square size={12} aria-hidden /> : <Play size={12} aria-hidden />}
        {active ? <T>Stop reading</T> : <T>Read aloud</T>}
      </InlineButton>
      {state === "failed" ? (
        <span role="status" className="text-(color:--ex-text-muted)">
          <T>Could not read this message aloud.</T>
        </span>
      ) : null}
    </div>
  );
}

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
  const domain = useExodusDomainProjection(environmentId);
  const binding = domain.state.bindings[bindingId];
  const bot = binding === undefined ? undefined : domain.state.bots[binding.botId];

  const scope =
    binding?.generation === generation
      ? makeVoiceRunScope(environmentId, conversationId, binding, threadId)
      : null;
  const botId = bot?.lifecycle === "active" && bot.voiceProfile ? bot.botId : null;
  const voiceSource = useMemo<ReadAloudSource | null>(() => {
    if (!canOperate || !prepared || botId === null) return null;
    return {
      synthesize: (requestId, signal) =>
        runEnvironmentSpeech(
          synthesizeEnvironmentSpeech(prepared, { botId, requestId, text }, () => !signal.aborted),
          { signal },
        ),
      cancel: (requestId) =>
        runEnvironmentSpeech(cancelEnvironmentSpeechSynthesis(prepared, requestId)),
    };
  }, [botId, canOperate, prepared, text]);

  return voiceSource === null ? null : (
    <MessageReadAloudButton
      visible={visible}
      source={voiceSource}
      runStop={scope !== null && runId !== null ? { scope, runId } : undefined}
    />
  );
}
