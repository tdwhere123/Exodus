import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ForkBringBackConclusionResult } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T, Var, useGT } from "gt-react";
import { useId, useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { ArrowUDownLeft, Check, Info, WarningCircle } from "~/ui/icons";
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
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

import {
  buildBringBackConclusionEnvelope,
  classifyForkBringBackDispatchResult,
  makeBringBackForkConclusionEnvelope,
  type ForkBringBackCandidate,
  type ForkDispatchInput,
} from "./forkController";
import "./fork-connected.css";

export async function submitBringBackConclusion(input: {
  readonly domainState?: DomainProjectionState | undefined;
  readonly forkConversationId: ConversationId;
  readonly citedSource: SourceRevisionRef;
  readonly note: string;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<ForkDispatchInput>;
  readonly createRequestId: () => string;
}): Promise<
  | { readonly ok: true; readonly result: ForkBringBackConclusionResult }
  | { readonly ok: false; readonly message: string }
> {
  const trimmedNote = input.note.trim();
  let envelope: CommandEnvelope;
  if (input.domainState !== undefined) {
    const built = buildBringBackConclusionEnvelope({
      domainState: input.domainState,
      forkConversationId: input.forkConversationId,
      citedSource: input.citedSource,
      note: trimmedNote,
      requestId: input.createRequestId(),
    });
    if (built.kind === "unavailable") {
      return { ok: false, message: built.message };
    }
    envelope = built.envelope;
  } else {
    envelope = makeBringBackForkConclusionEnvelope({
      requestId: input.createRequestId(),
      forkConversationId: input.forkConversationId,
      citedSource: input.citedSource,
      ...(trimmedNote ? { note: trimmedNote } : {}),
    });
  }

  try {
    const outcome = classifyForkBringBackDispatchResult(await input.onDispatchEnvelope(envelope));
    if (outcome.kind === "brought_back") {
      return { ok: true, result: outcome.result };
    }
    return { ok: false, message: outcome.message };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message.trim() ? error.message : String(error),
    };
  }
}

export interface BringBackConclusionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly forkConversationId: ConversationId;
  readonly forkTitle: string;
  readonly originLabel: string;
  readonly domainState?: DomainProjectionState | undefined;
  readonly candidates?: ReadonlyArray<ForkBringBackCandidate> | undefined;
  readonly initialCitedSource?: SourceRevisionRef | null | undefined;
  readonly initialNote?: string | undefined;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<ForkDispatchInput>)
    | undefined;
  readonly onBroughtBack?: ((result: ForkBringBackConclusionResult) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function BringBackConclusionDialog({
  open,
  onOpenChange,
  ...contentProps
}: BringBackConclusionDialogProps) {
  const [busy, setBusy] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy && !nextOpen) return;
    if (!nextOpen) setBusy(false);
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup data-slot="fork-bring-back-dialog" showCloseButton={false}>
        {open ? (
          <BringBackConclusionDialogContent
            {...contentProps}
            onBusyChange={setBusy}
            onOpenChange={handleOpenChange}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function BringBackConclusionDialogContent({
  forkConversationId,
  forkTitle,
  originLabel,
  domainState,
  candidates = [],
  initialCitedSource = null,
  initialNote,
  onDispatchEnvelope,
  onBroughtBack,
  createRequestId = randomUUID,
  onBusyChange,
  onOpenChange,
}: Omit<BringBackConclusionDialogProps, "open"> & {
  readonly onBusyChange: (busy: boolean) => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const excerptId = useId();
  const defaultCandidate = candidates.at(-1) ?? null;
  const [selectedSourceId, setSelectedSourceId] = useState<string>(
    initialCitedSource?.sourceId ?? defaultCandidate?.citedSource.sourceId ?? "",
  );
  const [note, setNote] = useState<string>(initialNote ?? defaultCandidate?.excerpt ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const selectedCandidate =
    candidates.find((candidate) => candidate.citedSource.sourceId === selectedSourceId) ??
    (selectedSourceId === "" ? defaultCandidate : null);
  const activeCitedSource: SourceRevisionRef | null =
    selectedCandidate?.citedSource ??
    (initialCitedSource && initialCitedSource.sourceId === selectedSourceId
      ? initialCitedSource
      : null);

  const handleSelectCandidate = (candidate: ForkBringBackCandidate) => {
    if (submitting) return;
    setSelectedSourceId(candidate.citedSource.sourceId);
    setNote(candidate.excerpt);
    setErrorMessage(null);
  };

  const handleConfirm = async () => {
    if (submitting) return;
    if (activeCitedSource === null) {
      setErrorMessage(gt("Select a completed Fork conclusion to cite before bringing it back."));
      return;
    }
    if (!onDispatchEnvelope) {
      setErrorMessage(gt("Command dispatch is unavailable."));
      return;
    }
    setSubmitting(true);
    onBusyChange(true);
    setErrorMessage(null);
    const outcome = await submitBringBackConclusion({
      domainState,
      forkConversationId,
      citedSource: activeCitedSource,
      note,
      onDispatchEnvelope,
      createRequestId,
    });
    setSubmitting(false);
    onBusyChange(false);
    if (outcome.ok) {
      onBroughtBack?.(outcome.result);
      onOpenChange(false);
      return;
    }
    setErrorMessage(outcome.message || gt("Could not bring back conclusion. Try again."));
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Bring back conclusion</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Reference a conclusion from <Var>{forkTitle}</Var> back into <Var>{originLabel}</Var>.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div data-slot="fork-dialog-notice" role="status">
          <Info size={16} aria-hidden="true" />
          <div data-slot="fork-dialog-notice-copy">
            <div>
              <Badge variant="secondary" size="sm">
                <T>Zero model execution</T>
              </Badge>
            </div>
            <span>
              <T>
                Posts a source-cited note back to the origin conversation without invoking or waking
                any model.
              </T>
            </span>
          </div>
        </div>

        {candidates.length > 0 ? (
          <div data-slot="fork-dialog-field">
            <span data-slot="fork-dialog-label">
              <T>Source citation</T>
            </span>
            <div
              role="radiogroup"
              aria-label={gt("Source citation")}
              data-slot="fork-citation-list"
            >
              {candidates.map((candidate) => {
                const selected = candidate.citedSource.sourceId === activeCitedSource?.sourceId;
                return (
                  <button
                    key={candidate.turnItemId}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-slot="fork-citation-option"
                    disabled={submitting}
                    onClick={() => handleSelectCandidate(candidate)}
                  >
                    <span data-slot="fork-citation-source">
                      <span>
                        <T>
                          <Var>{candidate.citedSource.sourceId}</Var> (rev{" "}
                          <Var>{candidate.citedSource.revision}</Var>)
                        </T>
                      </span>
                      {selected ? <Check size={13} aria-hidden="true" /> : null}
                    </span>
                    <p data-slot="fork-citation-preview">{candidate.excerpt}</p>
                  </button>
                );
              })}
            </div>
          </div>
        ) : activeCitedSource !== null ? (
          <div data-slot="fork-dialog-field">
            <span data-slot="fork-dialog-label">
              <T>Source citation</T>
            </span>
            <div data-slot="fork-citation-option" aria-checked="true">
              <span data-slot="fork-citation-source">
                <span>
                  <T>
                    <Var>{activeCitedSource.sourceId}</Var> (rev{" "}
                    <Var>{activeCitedSource.revision}</Var>)
                  </T>
                </span>
              </span>
            </div>
          </div>
        ) : (
          <div data-slot="fork-dialog-notice" role="status">
            <Info size={16} aria-hidden="true" />
            <span>
              <T>
                Wait for a completed assistant reply in this Fork before bringing a conclusion back.
              </T>
            </span>
          </div>
        )}

        <div data-slot="fork-dialog-field">
          <label htmlFor={excerptId} data-slot="fork-dialog-label">
            <T>Conclusion excerpt</T>
          </label>
          <Textarea
            id={excerptId}
            rows={4}
            value={note}
            disabled={submitting}
            placeholder={gt("Summarize or edit the conclusion to bring back")}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>

        {errorMessage !== null ? (
          <div data-slot="fork-dialog-error" role="alert">
            <WarningCircle size={15} weight="fill" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        ) : null}
      </DialogPanel>

      <DialogFooter>
        <Button variant="ghost" disabled={submitting} onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        <Button
          data-slot="dialog-action"
          disabled={submitting || activeCitedSource === null || !onDispatchEnvelope}
          aria-busy={submitting}
          onClick={() => void handleConfirm()}
        >
          {submitting ? (
            <>
              <Spinner size="xs" />
              <T>Bringing back…</T>
            </>
          ) : (
            <>
              <ArrowUDownLeft size={14} aria-hidden="true" />
              <T>Bring back conclusion</T>
            </>
          )}
        </Button>
      </DialogFooter>
    </>
  );
}
