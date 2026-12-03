import type {
  RichUiComponentKind,
  RichViewActionReceipt,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";

import { INTERACTIVE_COMPONENT_RENDERERS } from "./actions/RichInteractiveComponents";
import type { RichServerActionOutcome } from "./actions/richActionState";
import { DISPLAY_COMPONENT_RENDERERS } from "./display/RichDisplayComponents";
import { createRestartSummaryConfirmationL1Registration } from "../header/RestartSegmentDialog";
import {
  type RichComponentActionFeedback,
  type RichContentRegistry,
  type RichL2ComponentRegistration,
  type RichL2RendererContext,
  defaultRichContentRegistry,
} from "./registry/richContentRegistry";

type AnyDefaultL2Registration = {
  [Kind in RichUiComponentKind]: RichL2ComponentRegistration<Kind>;
}[RichUiComponentKind];

function resolvePersistedReceipt(
  feedback: RichComponentActionFeedback | undefined,
): RichViewActionReceipt | null {
  return feedback?.status === "committed" ? feedback.receipt : null;
}

function createServerActionHandler(context: RichL2RendererContext) {
  return (submission: {
    readonly envelope: RichViewServerActionEnvelope;
  }): RichServerActionOutcome => {
    context.dispatchAction(submission.envelope);
  };
}

const DEFAULT_RICH_CONTENT_L2_REGISTRATIONS: ReadonlyArray<AnyDefaultL2Registration> = [
  {
    kind: "table",
    interactionChannel: "local",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.table({
        viewId: context.view.viewId,
        component,
        localState: context.localState,
        onLocalAction: (envelope) => {
          context.dispatchAction(envelope);
        },
      }),
  },
  {
    kind: "chart",
    interactionChannel: "local",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.chart({
        viewId: context.view.viewId,
        component,
      }),
  },
  {
    kind: "metric_compare",
    interactionChannel: "readonly",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.metric_compare({
        viewId: context.view.viewId,
        component,
      }),
  },
  {
    kind: "spec_sheet",
    interactionChannel: "readonly",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.spec_sheet({
        viewId: context.view.viewId,
        component,
      }),
  },
  {
    kind: "steps",
    interactionChannel: "readonly",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.steps({
        viewId: context.view.viewId,
        component,
      }),
  },
  {
    kind: "excerpt",
    interactionChannel: "readonly",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.excerpt({
        viewId: context.view.viewId,
        component,
      }),
  },
  {
    kind: "artifact_preview",
    interactionChannel: "local",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.artifact_preview({
        viewId: context.view.viewId,
        component,
        onLocalAction: (envelope) => {
          context.dispatchAction(envelope);
        },
        onOpenArtifactPreview: (envelope) => {
          context.dispatchAction(envelope);
        },
      }),
  },
  {
    kind: "choice_checklist",
    interactionChannel: "server",
    render: ({ component, context }) =>
      INTERACTIVE_COMPONENT_RENDERERS.choice_checklist({
        viewId: context.view.viewId,
        sourceVersion: context.view.sourceVersion,
        component,
        persistedReceipt: resolvePersistedReceipt(context.actionFeedback),
        onSubmitAction: createServerActionHandler(context),
        onContinueWithSelection: (envelope) => {
          context.dispatchAction(envelope);
        },
      }),
  },
  {
    kind: "option_compare",
    interactionChannel: "server",
    render: ({ component, context }) =>
      INTERACTIVE_COMPONENT_RENDERERS.option_compare({
        viewId: context.view.viewId,
        sourceVersion: context.view.sourceVersion,
        component,
        persistedReceipt: resolvePersistedReceipt(context.actionFeedback),
        onSubmitAction: createServerActionHandler(context),
        onContinueWithSelection: (envelope) => {
          context.dispatchAction(envelope);
        },
      }),
  },
  {
    kind: "form",
    interactionChannel: "server",
    render: ({ component, context }) =>
      INTERACTIVE_COMPONENT_RENDERERS.form({
        viewId: context.view.viewId,
        sourceVersion: context.view.sourceVersion,
        component,
        persistedReceipt: resolvePersistedReceipt(context.actionFeedback),
        onSubmitAction: createServerActionHandler(context),
      }),
  },
];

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
  return registry;
}
