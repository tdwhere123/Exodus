/**
 * Wire BizStore outbox delivery to Pi Harness public APIs only.
 */
import { openBizStore } from "./store.mjs";

/**
 * @param {import('./store.mjs').BizStore} store
 * @param {import('@earendil-works/pi-durable').Harness} harness
 * @param {import('@earendil-works/chord').Context} context
 */
export function piDepsFromHarness(harness, context) {
  return {
    context,
    async getConversation(piConversationId) {
      return harness.conversation(piConversationId, context);
    },
  };
}

export { openBizStore };
