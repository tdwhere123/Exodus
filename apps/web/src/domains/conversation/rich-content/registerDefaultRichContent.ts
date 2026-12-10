import { RICH_UI_COMPONENT_SPECS, type RichUiComponentKind } from "@exodus/contracts/content";
import { createElement } from "react";

import {
  RichChoiceChecklistCard,
  RichFormCard,
  RichOptionCompareCard,
  type RichServerActionHandler,
  type RichServerActionOutcome,
} from "./actions/RichInteractiveComponents";
import {
  RichArtifactPreviewCard,
  RichChartCard,
  RichExcerptCard,
  RichMetricCompareCard,
  RichSpecSheetCard,
  RichStepsCard,
  RichTableCard,
} from "./display/RichDisplayComponents";
import { createRestartSummaryConfirmationL1Registration } from "../header/RestartSegmentDialog";
import { registerTimelineL1Cards } from "./registerTimelineL1Cards";
import {
  type RichContentRegistry,
  type RichL2ComponentRegistration,
  type RichL2RendererContext,
  defaultRichContentRegistry,
} from "./registry/richContentRegistry";

function builtIn<K extends RichUiComponentKind>(
  kind: K,
  render: RichL2ComponentRegistration<K>["render"],
): RichL2ComponentRegistration<K> {
  return { kind, interactionChannel: RICH_UI_COMPONENT_SPECS[kind].interactionChannel, render };
}

function serverCardProps(context: RichL2RendererContext) {
  const onSubmitAction: RichServerActionHandler | undefined =
    context.serverActionAvailable === true
      ? ({ envelope }) => context.dispatchAction(envelope) as Promise<RichServerActionOutcome>
      : undefined;
  return {
    viewId: context.view.viewId,
    sourceVersion: context.view.sourceVersion,
    persistedReceipt:
      context.actionFeedback?.status === "committed" ? context.actionFeedback.receipt : null,
    onSubmitAction,
  };
}

const BUILT_INS = {
  table: builtIn("table", ({ component, context }) =>
    createElement(RichTableCard, {
      component,
      viewId: context.view.viewId,
      localState: context.localState,
      onLocalAction: (envelope) => {
        context.dispatchAction(envelope);
      },
    }),
  ),
  chart: builtIn("chart", ({ component }) => createElement(RichChartCard, { component })),
  metric_compare: builtIn("metric_compare", ({ component }) =>
    createElement(RichMetricCompareCard, { component }),
  ),
  spec_sheet: builtIn("spec_sheet", ({ component }) =>
    createElement(RichSpecSheetCard, { component }),
  ),
  steps: builtIn("steps", ({ component }) => createElement(RichStepsCard, { component })),
  excerpt: builtIn("excerpt", ({ component, context }) =>
    createElement(RichExcerptCard, {
      component,
      viewId: context.view.viewId,
      onJumpToSource: context.onJumpToSource,
    }),
  ),
  artifact_preview: builtIn("artifact_preview", ({ component, context }) =>
    createElement(RichArtifactPreviewCard, {
      component,
      viewId: context.view.viewId,
      onOpenArtifactPreview: (envelope) => {
        context.dispatchAction(envelope);
      },
    }),
  ),
  choice_checklist: builtIn("choice_checklist", ({ component, context }) =>
    createElement(RichChoiceChecklistCard, {
      component,
      ...serverCardProps(context),
    }),
  ),
  option_compare: builtIn("option_compare", ({ component, context }) =>
    createElement(RichOptionCompareCard, {
      component,
      ...serverCardProps(context),
    }),
  ),
  form: builtIn("form", ({ component, context }) =>
    createElement(RichFormCard, {
      component,
      ...serverCardProps(context),
    }),
  ),
} satisfies { [K in RichUiComponentKind]: RichL2ComponentRegistration<K> };
const DEFAULT_RICH_CONTENT_L2_REGISTRATIONS = Object.values(BUILT_INS);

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
  const missing = DEFAULT_RICH_CONTENT_L2_REGISTRATIONS.filter(
    (registration) => registry.getL2Component(registration.kind) === undefined,
  );
  if (missing.length > 0) {
    registry.registerL2Components(missing);
  }
  registerConversationRestartSummaryL1Card(registry);
  registerTimelineL1Cards(registry);
  return registry;
}
