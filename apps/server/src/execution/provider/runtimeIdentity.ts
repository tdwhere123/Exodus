import type { ProviderDriverKind, ProviderTurnId } from "@exodus/contracts/protocol/identity";
import { derive, type IdAllocatorV2 } from "@exodus/provider-core/server/IdAllocator";

interface NativeTurn {
  readonly driver: ProviderDriverKind;
  readonly providerTurnId: ProviderTurnId;
}

// Pi can reuse a call ID on a later turn. Live output, inherited work and the
// durable projection must all identify the call by its original turn.
export function runtimeToolIdentity(
  event: NativeTurn & {
    readonly toolCallId: string;
    readonly parentToolCallId?: string | undefined;
  },
) {
  const ref = (id: string) => ({
    driver: event.driver,
    nativeItemId: `${event.providerTurnId}:tool:${id}`,
  });
  const tool = ref(event.toolCallId);
  const parent = event.parentToolCallId ? ref(event.parentToolCallId) : null;
  return {
    itemId: derive.turnItemFromProviderItem(tool),
    nodeId: derive.nodeFromProviderItem(tool),
    parentItemId: parent ? derive.turnItemFromProviderItem(parent) : null,
    parentNodeId: parent ? derive.nodeFromProviderItem(parent) : null,
  };
}

export function runtimeContentIdentity(
  idAllocator: IdAllocatorV2["Service"],
  event: NativeTurn & { readonly contentIndex: number },
) {
  const nativeItemId = `${event.providerTurnId}:content:${event.contentIndex}`;
  const ref = { driver: event.driver, nativeItemId };
  return {
    itemId: idAllocator.derive.turnItemFromProviderItem(ref),
    nodeId: idAllocator.derive.nodeFromProviderItem(ref),
    messageId: idAllocator.derive.messageFromProviderItem(ref),
    nativeItemId,
  };
}
