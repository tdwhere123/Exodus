import type {
  RichActionId,
  RichChoiceChecklistComponent,
  RichOptionCompareComponent,
  RichServerActionKind,
  RichViewActionReceipt,
  RichViewId,
  RichViewInvalidationReason,
  RichViewServerActionEnvelope,
} from "@exodus/contracts/content";
import type { EntityVersion, RequestId } from "@exodus/contracts/protocol/identity";
import { useMessages } from "gt-react";
import { useRef, useState } from "react";

import { classifyRichActionError, type ClassifiedRichActionError } from "./richActionErrors";
import {
  buildChoiceActionSubmission,
  defaultCreateActionIds,
  executeRichServerAction,
  isBlockingRichActionError,
  resolveInitialChoiceOptionIds,
  toggleChoiceOptionId,
  type RichServerActionHandler,
} from "./richActionState";

type Choice = RichOptionCompareComponent | RichChoiceChecklistComponent;

export interface RichChoiceCardProps<C extends Choice> {
  readonly component: C;
  readonly viewId: RichViewId;
  readonly sourceVersion: EntityVersion;
  readonly viewInvalidatedReason?: RichViewInvalidationReason | null | undefined;
  readonly persistedReceipt?: RichViewActionReceipt | null | undefined;
  readonly persistedSelection?: ReadonlyArray<string> | null | undefined;
  readonly initialSubmitting?: boolean | undefined;
  readonly initialError?: unknown;
  readonly createIds?:
    | (() => { readonly actionId: RichActionId; readonly requestId: RequestId })
    | undefined;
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

export function useRichChoiceSubmission({
  component,
  viewId,
  sourceVersion,
  viewInvalidatedReason,
  persistedReceipt,
  persistedSelection,
  initialSubmitting = false,
  initialError,
  createIds = defaultCreateActionIds,
  onSubmitAction,
  onContinueWithSelection,
}: RichChoiceCardProps<Choice>) {
  const messages = useMessages();
  const allowContinue = component.allowContinue !== false;
  const [draftOptionIds, setSelectedOptionIds] = useState<ReadonlyArray<string>>(() =>
    resolveInitialChoiceOptionIds(
      component,
      component.kind === "option_compare"
        ? persistedSelection
        : (persistedReceipt?.continuation?.selectedOptionIds ??
            persistedReceipt?.submittedSelection ??
            persistedSelection),
    ),
  );
  const [submittingKind, setSubmittingKind] = useState<
    "choice_submit" | "continue_with_selection" | null
  >(() =>
    initialSubmitting ? (allowContinue ? "continue_with_selection" : "choice_submit") : null,
  );
  const submitting = submittingKind !== null;
  const [submittedKind, setSubmittedKind] = useState<RichServerActionKind | null>(
    () => persistedReceipt?.actionKind ?? null,
  );
  const [receiptExpanded, setReceiptExpanded] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [serverError, setServerError] = useState<ClassifiedRichActionError | null>(() => {
    if (viewInvalidatedReason !== undefined && viewInvalidatedReason !== null) {
      return classifyRichActionError(
        { _tag: "view_invalidated", viewId, reason: viewInvalidatedReason },
        messages,
      );
    }
    return initialError !== undefined ? classifyRichActionError(initialError, messages) : null;
  });

  const inFlightRef = useRef(false);
  const pendingActionRef = useRef<{ signature: string; actionId: RichActionId } | null>(null);
  const shownKind =
    component.kind === "choice_checklist" && submittedKind === "continue_with_selection"
      ? submittedKind
      : (persistedReceipt?.actionKind ?? submittedKind);
  const savedOptionIds =
    persistedReceipt?.continuation?.selectedOptionIds ??
    persistedReceipt?.submittedSelection ??
    persistedSelection;
  // Receipts can arrive after this card has mounted. Derive the committed choice
  // from the receipt instead of preserving a draft initialized with defaults.
  const selectedOptionIds = persistedReceipt == null ? draftOptionIds : (savedOptionIds ?? []);
  const isCommitted = shownKind !== null;
  const continuationDispatch = persistedReceipt?.continuationDispatch;
  const canRetryContinuation =
    continuationDispatch === "failed" || continuationDispatch === "not_sent";
  const hasBlockingError = isBlockingRichActionError(serverError);
  const controlsDisabled = submitting || isCommitted || hasBlockingError;

  const handleToggle = (optionId: string) => {
    if (controlsDisabled) return;
    setSelectedOptionIds((current) => toggleChoiceOptionId(component, current, optionId));
    setValidationError(null);
    if (serverError?.canRetryWithCurrentInput) {
      setServerError(null);
    }
  };

  const handleAction = async (actionKind: "choice_submit" | "continue_with_selection") => {
    const canContinueAfterSave =
      actionKind === "continue_with_selection" &&
      allowContinue &&
      (shownKind === "choice_submit" || canRetryContinuation) &&
      (persistedReceipt == null || savedOptionIds != null);
    if (!onSubmitAction || inFlightRef.current || submitting || hasBlockingError) return;
    if (
      isCommitted &&
      !(component.kind === "option_compare" ? canRetryContinuation : canContinueAfterSave)
    )
      return;

    const signature = JSON.stringify([
      actionKind,
      component.componentId,
      sourceVersion,
      selectedOptionIds,
    ]);
    const generated = createIds();
    const actionId =
      pendingActionRef.current?.signature === signature
        ? pendingActionRef.current.actionId
        : generated.actionId;
    pendingActionRef.current = { signature, actionId };

    const built = buildChoiceActionSubmission({
      actionKind,
      actionId,
      requestId: generated.requestId,
      viewId,
      sourceVersion,
      component,
      selectedOptionIds,
      resolve: messages,
    });
    if (!built.ok) {
      setValidationError(built.message);
      return;
    }

    inFlightRef.current = true;
    setSubmittingKind(actionKind);
    setValidationError(null);
    setServerError(null);

    const result = await executeRichServerAction({
      submission: built.submission,
      isInFlight: false,
      submitAction: onSubmitAction,
      resolve: messages,
    });

    inFlightRef.current = false;
    setSubmittingKind(null);

    if (result.status === "committed") {
      pendingActionRef.current = null;
      setSubmittedKind(actionKind);
      if (
        actionKind === "continue_with_selection" &&
        built.submission.envelope.actionKind === "continue_with_selection"
      ) {
        onContinueWithSelection?.(built.submission.envelope);
      }
      return;
    }

    if (result.status === "error") {
      if (!result.classified.canRetryWithCurrentInput) {
        pendingActionRef.current = null;
      }
      setServerError(result.classified);
    }
  };

  const submitState = isCommitted
    ? "submitted"
    : submitting
      ? "submitting"
      : serverError !== null
        ? "error"
        : "idle";
  return {
    allowContinue,
    submitting,
    submittingKind,
    receiptExpanded,
    setReceiptExpanded,
    validationError,
    serverError,
    shownKind,
    savedOptionIds,
    selectedOptionIds,
    isCommitted,
    continuationDispatch,
    canRetryContinuation,
    hasBlockingError,
    controlsDisabled,
    handleToggle,
    handleAction,
    submitState,
  };
}
