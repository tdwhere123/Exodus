import type {
  RichChoiceChecklistComponent,
  RichFormComponent,
  RichFormFieldValue,
  RichOptionCompareComponent,
  RichViewActionReceipt,
  RichViewId,
  RichViewInvalidationReason,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { EntityVersion } from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";

import {
  buildChoiceActionSubmission,
  buildFormActionSubmission,
  executeRichServerAction,
  resolveInitialChoiceOptionIds,
  resolveInitialFormValues,
  toggleChoiceOptionId,
  validateRichFormClientFields,
  type RichServerActionExecutionResult,
  type RichServerActionHandler,
  type RichServerActionOutcome,
  type RichServerActionSubmission,
} from "./richActionState";
import {
  RichChoiceChecklistCard,
  type RichChoiceChecklistCardProps,
} from "./RichChoiceChecklistCard";
import { RichFormCard, type RichFormCardProps } from "./RichFormCard";
import { RichOptionCompareCard, type RichOptionCompareCardProps } from "./RichOptionCompareCard";

export {
  RichChoiceChecklistCard,
  RichFormCard,
  RichOptionCompareCard,
  buildChoiceActionSubmission,
  buildFormActionSubmission,
  executeRichServerAction,
  resolveInitialChoiceOptionIds,
  resolveInitialFormValues,
  toggleChoiceOptionId,
  validateRichFormClientFields,
  type RichChoiceChecklistCardProps,
  type RichFormCardProps,
  type RichOptionCompareCardProps,
  type RichServerActionExecutionResult,
  type RichServerActionHandler,
  type RichServerActionOutcome,
  type RichServerActionSubmission,
};

export interface RichInteractiveComponentRendererProps<
  Component extends RichChoiceChecklistComponent | RichOptionCompareComponent | RichFormComponent =
    | RichChoiceChecklistComponent
    | RichOptionCompareComponent
    | RichFormComponent,
> {
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly component: Component;
  readonly viewInvalidatedReason?: RichViewInvalidationReason | null | undefined;
  readonly persistedReceipt?: RichViewActionReceipt | null | undefined;
  readonly persistedSelection?: ReadonlyArray<string> | null | undefined;
  readonly persistedValues?: Readonly<Record<string, RichFormFieldValue>> | null | undefined;
  readonly onSubmitAction?: RichServerActionHandler | undefined;
  readonly onContinueWithSelection?:
    | ((
        envelope: Extract<
          RichViewServerActionEnvelope,
          { readonly actionKind: "continue_with_selection" }
        >,
      ) => void)
    | undefined;
  readonly onReloadView?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export const INTERACTIVE_COMPONENT_RENDERERS: {
  readonly choice_checklist: (
    props: RichInteractiveComponentRendererProps<RichChoiceChecklistComponent>,
  ) => ReactNode;
  readonly option_compare: (
    props: RichInteractiveComponentRendererProps<RichOptionCompareComponent>,
  ) => ReactNode;
  readonly form: (props: RichInteractiveComponentRendererProps<RichFormComponent>) => ReactNode;
} = {
  choice_checklist: (props) => (
    <RichChoiceChecklistCard
      className={props.className}
      component={props.component}
      onContinueWithSelection={props.onContinueWithSelection}
      onReloadView={props.onReloadView}
      onSubmitAction={props.onSubmitAction}
      persistedReceipt={props.persistedReceipt}
      persistedSelection={props.persistedSelection}
      sourceVersion={props.sourceVersion}
      viewId={props.viewId}
      viewInvalidatedReason={props.viewInvalidatedReason}
    />
  ),
  option_compare: (props) => (
    <RichOptionCompareCard
      className={props.className}
      component={props.component}
      onContinueWithSelection={props.onContinueWithSelection}
      onReloadView={props.onReloadView}
      onSubmitAction={props.onSubmitAction}
      persistedReceipt={props.persistedReceipt}
      persistedSelection={props.persistedSelection}
      sourceVersion={props.sourceVersion}
      viewId={props.viewId}
      viewInvalidatedReason={props.viewInvalidatedReason}
    />
  ),
  form: (props) => (
    <RichFormCard
      className={props.className}
      component={props.component}
      onReloadView={props.onReloadView}
      onSubmitAction={props.onSubmitAction}
      persistedReceipt={props.persistedReceipt}
      persistedValues={props.persistedValues}
      sourceVersion={props.sourceVersion}
      viewId={props.viewId}
      viewInvalidatedReason={props.viewInvalidatedReason}
    />
  ),
};
