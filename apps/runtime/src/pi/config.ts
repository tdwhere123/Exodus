import type { Context } from "@earendil-works/chord";
import type { Conversation, ModelRef } from "@earendil-works/pi-durable";
import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export type AgentConfigSnapshot = {
  readonly configRevision: string;
  readonly model: ModelRef;
  readonly thinkingLevel: ModelThinkingLevel;
};

/**
 * Apply agent model/thinking when idle (or at a safe boundary).
 * In-flight generation keeps prepare-time checkpoint (Pi behavior); callers
 * should prefer waitForIdle before switching when a hard cutover is required.
 */
export async function applyConfigWhenIdle(
  conversation: Conversation,
  snapshot: AgentConfigSnapshot,
  context: Context,
): Promise<{ applied: true; revision: string }> {
  await conversation.waitForIdle(context);
  await conversation.configure(
    {
      model: snapshot.model,
      thinkingLevel: snapshot.thinkingLevel,
    },
    context,
  );
  return { applied: true, revision: snapshot.configRevision };
}

/**
 * Best-effort configure without waiting. In-flight GenerationTask keeps its
 * request checkpoint model/thinkingLevel; the new revision applies on the
 * next prepare after the current run settles.
 */
export async function stageConfig(
  conversation: Conversation,
  snapshot: AgentConfigSnapshot,
  context: Context,
): Promise<{ staged: true; revision: string }> {
  await conversation.configure(
    {
      model: snapshot.model,
      thinkingLevel: snapshot.thinkingLevel,
    },
    context,
  );
  return { staged: true, revision: snapshot.configRevision };
}
