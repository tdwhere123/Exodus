import type {
  RichUiComponentKind,
  RichViewActionReceipt,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";

import { INTERACTIVE_COMPONENT_RENDERERS } from "./actions/RichInteractiveComponents";
import type { RichServerActionOutcome } from "./actions/richActionState";
import { DISPLAY_COMPONENT_RENDERERS } from "./display/RichDisplayComponents";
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
    kind: "metric_compare",
    interactionChannel: "readonly",
    render: ({ component, context }) =>
      DISPLAY_COMPONENT_RENDERERS.metric_compare({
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

export function registerDefaultRichContent(
  registry: RichContentRegistry = defaultRichContentRegistry,
): RichContentRegistry {
  const missing = DEFAULT_RICH_CONTENT_L2_REGISTRATIONS.filter(
    (registration) => registry.getL2Component(registration.kind) === undefined,
  );
  if (missing.length > 0) {
    registry.registerL2Components(missing);
  }
  return registry;
}
