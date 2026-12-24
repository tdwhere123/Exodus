import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { CompactionId, ForkCreateSuccess } from "@exodus/contracts/conversation";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type {
  BindingId,
  BotId,
  ConversationId,
  PiModelSelection,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T, Var, msg, useGT } from "gt-react";
import { useId, useRef, useState } from "react";
import { m } from "~/i18n/messages";

import { randomUUID } from "~/host/identity/clientIds";
import { WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import {
  buildSummaryContinuationEnvelope,
  classifyForkCreateOutcome,
  makeCreateSummaryContinuationEnvelope,
  type ForkCreateFailureClassification,
  type ForkDispatchInput,
} from "./forkController";
import "../fork.css";

function extractContinuationReceipt(dispatchResult: ForkDispatchInput): CommandReceipt | null {
  if (dispatchResult === undefined) return null;
  if ("_tag" in dispatchResult) {
    return dispatchResult._tag === "Success" ? dispatchResult.value : null;
  }
  return dispatchResult;
}

function isConfirmedSummaryContinuationReceipt(
  receipt: CommandReceipt | null,
  envelope: CommandEnvelope,
): boolean {
  if (receipt === null) return false;
  if (receipt.command !== envelope.command || receipt.requestId !== envelope.requestId) {
    return false;
  }
  if (receipt.outcome.kind === "success") return true;
  const errorTag: string = receipt.outcome.error._tag;
  return errorTag !== "unknown_outcome" && errorTag !== "internal_fault";
}

function summaryContinuationIntentKey(input: {
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly trimmedTitle: string | undefined;
  readonly modelOverride?: PiModelSelection | null | undefined;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
  readonly confirmedCompactionId?: CompactionId | null | undefined;
}): string {
  return JSON.stringify([
    input.originConversationId,
    input.originBindingId,
    input.targetProjectId ?? null,
    input.trimmedTitle ?? "",
    input.modelOverride ?? null,
    input.explicitSources ?? null,
    input.confirmedCompactionId ?? null,
  ]);
}

export async function submitForkSummaryContinuation(input: {
  readonly domainState?: DomainProjectionState | undefined;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly title?: string | undefined;
  readonly modelOverride?: PiModelSelection | null | undefined;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
  readonly confirmedCompactionId?: CompactionId | null | undefined;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<ForkDispatchInput>;
  readonly createRequestId: () => string;
  readonly pendingEnvelopes?: Map<string, CommandEnvelope> | undefined;
}): Promise<
  | { readonly ok: true; readonly result: ForkCreateSuccess }
  | {
      readonly ok: false;
      readonly message: string;
      readonly grantRequired?: { readonly botId: BotId; readonly projectId: ProjectId };
    }
> {
  const trimmedTitle = input.title?.trim();
  const intentKey = summaryContinuationIntentKey({
    originConversationId: input.originConversationId,
    originBindingId: input.originBindingId,
    targetProjectId: input.targetProjectId,
    trimmedTitle,
    modelOverride: input.modelOverride,
    explicitSources: input.explicitSources,
    confirmedCompactionId: input.confirmedCompactionId,
  });
  let envelope = input.pendingEnvelopes?.get(intentKey);
  if (envelope === undefined) {
    if (input.domainState !== undefined) {
      const built = buildSummaryContinuationEnvelope({
        domainState: input.domainState,
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        targetProjectId: input.targetProjectId,
        title: trimmedTitle,
        modelOverride: input.modelOverride,
        explicitSources: input.explicitSources,
        confirmedCompactionId: input.confirmedCompactionId,
        requestId: input.createRequestId(),
      });
      if (built.kind === "grant_required") {
        return {
          ok: false,
          message: built.message,
          grantRequired: { botId: built.botId, projectId: built.projectId },
        };
      }
      if (built.kind === "unavailable") {
        return { ok: false, message: built.message };
      }
      envelope = built.envelope;
    } else {
      envelope = makeCreateSummaryContinuationEnvelope({
        requestId: input.createRequestId(),
        originConversationId: input.originConversationId,
        originBindingId: input.originBindingId,
        targetProjectId: input.targetProjectId,
        ...(trimmedTitle ? { title: trimmedTitle } : {}),
        ...(input.modelOverride === undefined ? {} : { modelOverride: input.modelOverride }),
        ...(input.explicitSources === undefined ? {} : { explicitSources: input.explicitSources }),
        ...(input.confirmedCompactionId === undefined
          ? {}
          : { confirmedCompactionId: input.confirmedCompactionId }),
      });
    }
    input.pendingEnvelopes?.set(intentKey, envelope);
  }

  try {
    const dispatchResult = await input.onDispatchEnvelope(envelope);
    const receipt = extractContinuationReceipt(dispatchResult);
    if (isConfirmedSummaryContinuationReceipt(receipt, envelope)) {
      input.pendingEnvelopes?.delete(intentKey);
    }
    if (
      receipt !== null &&
      (receipt.command !== envelope.command || receipt.requestId !== envelope.requestId)
    ) {
      return {
        ok: false,
        message: m(msg("Unexpected command receipt received.")),
      };
    }
    const outcome = classifyForkCreateOutcome(dispatchResult);
    if (outcome.kind === "created") {
      return { ok: true, result: outcome.result };
    }
    if (outcome.kind === "project_grant_required") {
      return {
        ok: false,
        message: outcome.message,
        grantRequired: { botId: outcome.botId, projectId: outcome.projectId },
      };
    }
    return {
      ok: false,
      message: outcome.detail ? `${outcome.message} (${outcome.detail})` : outcome.message,
    };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message.trim() ? error.message : String(error),
    };
  }
}

export interface ForkFailureContinuationDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly failure: ForkCreateFailureClassification | null;
  readonly originConversationId: ConversationId;
  readonly originBindingId: BindingId;
  readonly targetProjectId: ProjectId | null;
  readonly originProjectName?: string | null | undefined;
  readonly targetProjectName?: string | null | undefined;
  readonly suggestedTitle?: string | undefined;
  readonly modelOverride?: PiModelSelection | null | undefined;
  readonly explicitSources?: ReadonlyArray<SourceRevisionRef> | undefined;
  readonly confirmedCompactionId?: CompactionId | null | undefined;
  readonly domainState?: DomainProjectionState | undefined;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<ForkDispatchInput>)
    | undefined;
  readonly onContinuationCreated?: ((result: ForkCreateSuccess) => void) | undefined;
  readonly onRequestProjectGrant?:
    | ((details: { readonly botId: BotId; readonly projectId: ProjectId }) => void)
    | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function ForkFailureContinuationDialog({
  open,
  onOpenChange,
  ...contentProps
}: ForkFailureContinuationDialogProps) {
  const [busy, setBusy] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy && !nextOpen) return;
    if (!nextOpen) setBusy(false);
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup data-fork-dialog="failure" showCloseButton={false}>
        {open ? (
          <ForkFailureContinuationDialogContent
            {...contentProps}
            onBusyChange={setBusy}
            onOpenChange={handleOpenChange}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function ForkFailureContinuationDialogContent({
  failure,
  originConversationId,
  originBindingId,
  targetProjectId,
  originProjectName,
  targetProjectName,
  suggestedTitle = "",
  modelOverride,
  explicitSources,
  confirmedCompactionId,
  domainState,
  onDispatchEnvelope,
  onContinuationCreated,
  onRequestProjectGrant,
  createRequestId = randomUUID,
  onBusyChange,
  onOpenChange,
}: Omit<ForkFailureContinuationDialogProps, "open"> & {
  readonly onBusyChange: (busy: boolean) => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const titleInputId = useId();
  const [title, setTitle] = useState(suggestedTitle);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const pendingEnvelopesRef = useRef<Map<string, CommandEnvelope>>(new Map());

  const isCrossProject = failure?.kind === "cross_project_requires_summary";
  const canContinue = failure?.canContinueWithSummary !== false;
  const resolvedTargetLabel = targetProjectName ?? gt("Personal (no project)");

  const handleContinueWithSummary = async () => {
    if (submitting || !canContinue) return;
    if (!onDispatchEnvelope) {
      setErrorMessage(gt("Command dispatch is unavailable."));
      return;
    }
    setSubmitting(true);
    onBusyChange(true);
    setErrorMessage(null);
    const outcome = await submitForkSummaryContinuation({
      domainState,
      originConversationId,
      originBindingId,
      targetProjectId,
      title,
      modelOverride,
      explicitSources,
      confirmedCompactionId,
      onDispatchEnvelope,
      createRequestId,
      pendingEnvelopes: pendingEnvelopesRef.current,
    });
    setSubmitting(false);
    onBusyChange(false);
    if (outcome.ok) {
      onContinuationCreated?.(outcome.result);
      onOpenChange(false);
      return;
    }
    if (outcome.grantRequired) {
      onRequestProjectGrant?.(outcome.grantRequired);
    }
    setErrorMessage(outcome.message || gt("Could not create summary continuation."));
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {isCrossProject ? <T>Cross-project Fork requires summary</T> : <T>Native Fork failed</T>}
        </DialogTitle>
        <DialogDescription>
          {isCrossProject ? (
            originProjectName ? (
              <T>
                Branching from <Var>{originProjectName}</Var> to <Var>{resolvedTargetLabel}</Var>{" "}
                crosses a project boundary. Continue with an authorized summary instead.
              </T>
            ) : (
              <T>
                Target scope <Var>{resolvedTargetLabel}</Var> differs from the origin binding.
                Continue with an authorized summary instead.
              </T>
            )
          ) : (
            <T>
              A native branch could not be created cleanly. Review the failure details or start a
              summary continuation branch.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel data-slot="fork-dialog-panel">
        {failure !== null ? (
          <div
            data-slot={isCrossProject ? "fork-dialog-notice" : "fork-dialog-error"}
            role={isCrossProject ? "status" : "alert"}
          >
            {!isCrossProject ? <WarningCircle size={15} weight="fill" aria-hidden="true" /> : null}
            <div data-slot="fork-dialog-notice-copy">
              <span>{failure.message}</span>
              {failure.detail ? (
                <span data-slot="fork-layer-failure-detail">{failure.detail}</span>
              ) : null}
            </div>
          </div>
        ) : null}

        {canContinue ? (
          <>
            <div data-slot="fork-dialog-notice" role="status">
              <span>
                <T>
                  Summary continuation creates a fresh branch in <Var>{resolvedTargetLabel}</Var>{" "}
                  using authorized origin summaries and explicit sources.
                </T>
              </span>
            </div>

            <div data-slot="fork-dialog-field">
              <label htmlFor={titleInputId} data-slot="fork-dialog-label">
                <T>Branch title (optional)</T>
              </label>
              <Input
                id={titleInputId}
                size="compact"
                value={title}
                disabled={submitting}
                placeholder={gt("Summary continuation")}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
          </>
        ) : null}

        {errorMessage !== null ? (
          <div data-slot="fork-dialog-error" role="alert">
            <WarningCircle size={15} weight="fill" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        <Button variant="ghost-muted" disabled={submitting} onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        {canContinue ? (
          <Button
            variant="default"
            data-slot="dialog-action"
            disabled={submitting || !onDispatchEnvelope}
            aria-busy={submitting}
            onClick={() => void handleContinueWithSummary()}
          >
            {submitting ? (
              <>
                <Spinner size="xs" />
                <T>Creating branch…</T>
              </>
            ) : (
              <T>Continue with summary</T>
            )}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
