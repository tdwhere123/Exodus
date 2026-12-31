import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { memo } from "react";
import { RichContentHost } from "./registry/RichContentHostView";
import type { RichContentRegistry } from "./registry/richContentRegistry";

export const TimelineBotReceiptStack = memo(function TimelineBotReceiptStack({
  cards,
  registry,
  environmentId,
}: {
  readonly cards: NonNullable<TimelineWindowItem["botBatchResults"]>;
  readonly registry: RichContentRegistry;
  readonly environmentId: EnvironmentId;
}) {
  // L1 result receipts have no dependency on live L2 view actions or replay
  // state. Keep their actual card/portrait subtree across unrelated rich updates.
  return (
    <RichContentHost
      registry={registry}
      l1EnvironmentId={environmentId}
      blocks={cards.map((card) => ({ layer: "system", blockId: card.batchRequestId, card }))}
    />
  );
});
