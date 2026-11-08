import type { Context } from "@earendil-works/chord";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import type { DeliveryDeps } from "../biz/types.js";
import type { GenerationCancelRegistry } from "../biz/generation-cancel.js";

/**
 * Build outbox delivery deps from Pi Harness public APIs only.
 * Domain outbox never opens Pi private tables.
 */
export function piDeliveryDepsFromHarness(
  harness: Harness,
  context: Context,
  storage?: {
    submissionByRequest: (
      conversationId: ConversationId,
      requestId: string,
      context: Context,
    ) => Promise<{ id: string | number } | undefined | null>;
  },
  generations?: GenerationCancelRegistry | null,
): DeliveryDeps {
  const deps: DeliveryDeps = {
    context,
    async getConversation(piConversationId: string) {
      const conversation = await harness.conversation(
        Number(piConversationId) as ConversationId,
        context,
      );
      if (!conversation) return undefined;
      return {
        id: String(conversation.id),
        submit: conversation.submit.bind(conversation),
        abort: (ctx?: unknown) => conversation.abort((ctx as Context | undefined) ?? context),
      };
    },
  };
  if (storage) {
    deps.findSubmissionByRequest = async (piConversationId, requestId) => {
      const row = await storage.submissionByRequest(
        Number(piConversationId) as ConversationId,
        requestId,
        context,
      );
      return row?.id != null ? { id: String(row.id) } : undefined;
    };
  }
  if (generations) {
    deps.registerActiveGeneration = (logicalSessionId, cancel) => {
      generations.register(logicalSessionId, cancel);
    };
    deps.unregisterActiveGeneration = (logicalSessionId) => {
      generations.unregister(logicalSessionId);
    };
  }
  return deps;
}
