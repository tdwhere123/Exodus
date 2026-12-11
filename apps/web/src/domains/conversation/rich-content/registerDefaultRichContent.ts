import { RICH_UI_COMPONENT_KINDS, type RichUiPrimitiveKind } from "@exodus/contracts/content";

import { createRestartSummaryConfirmationL1Registration } from "../header/RestartSegmentDialog";
import { registerTimelineL1Cards } from "./registerTimelineL1Cards";
import {
  defaultRichContentRegistry,
  type RichContentRegistry,
  type RichL2PrimitiveRegistration,
  type RichPrimitiveInteractionChannel,
} from "./registry/richContentRegistry";

const INTERACTION_CHANNEL_BY_PRIMITIVE: Readonly<
  Record<RichUiPrimitiveKind, RichPrimitiveInteractionChannel>
> = {
  stack: "readonly",
  grid: "readonly",
  card: "readonly",
  tabs: "local",
  divider: "readonly",
  text: "readonly",
  badge: "readonly",
  metric: "readonly",
  table: "local",
  chart: "readonly",
  steps: "readonly",
  excerpt: "local",
  artifact: "local",
  field: "local",
  choice: "local",
  button: "server",
};

const DEFAULT_L2_PRIMITIVE_REGISTRATIONS: ReadonlyArray<RichL2PrimitiveRegistration> =
  RICH_UI_COMPONENT_KINDS.map((kind) => ({
    kind,
    interactionChannel: INTERACTION_CHANNEL_BY_PRIMITIVE[kind],
  }));

export function registerConversationRestartSummaryL1Card(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  if (registry.getL1Card("restart_summary_confirmation") === undefined) {
    registry.registerL1Card(createRestartSummaryConfirmationL1Registration());
  }
  return registry;
}

export function registerDefaultRichContent(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  const missing = DEFAULT_L2_PRIMITIVE_REGISTRATIONS.filter(
    (registration) => registry.getL2Component(registration.kind) === undefined,
  );
  if (missing.length > 0) {
    registry.registerL2Components(missing);
  }
  registerConversationRestartSummaryL1Card(registry);
  registerTimelineL1Cards(registry);
  return registry;
}
