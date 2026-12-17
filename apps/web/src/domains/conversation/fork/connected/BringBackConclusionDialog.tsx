import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ForkBringBackConclusionResult } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { ConversationId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { CaretDown, WarningCircle } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
} from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

import {
  buildBringBackConclusionEnvelope,
  classifyForkBringBackDispatchResult,
  makeBringBackForkConclusionEnvelope,
  type ForkBringBackCandidate,
  type ForkDispatchInput,
} from "./forkController";
import "../fork.css";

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
  readonly botName: string;
  readonly originLabel: string;
  readonly domainState?: DomainProjectionState | undefined;
  readonly candidates: ReadonlyArray<ForkBringBackCandidate>;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<ForkDispatchInput>)
    | undefined;
  readonly onBroughtBack?: ((result: ForkBringBackConclusionResult) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function BringBackConclusionDialog({
  open,
  onOpenChange,
  ...props
}: BringBackConclusionDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogPopup
        data-fork-dialog="bring-back"
        showCloseButton={false}
        bottomStickOnMobile={false}
      >
        {open && (
          <BringBackConclusionDialogContent
            key={props.forkConversationId}
            {...props}
            submitting={busy}
            onBusyChange={setBusy}
            onOpenChange={onOpenChange}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function BringBackConclusionDialogContent({
  forkConversationId,
  botName,
  originLabel,
  domainState,
  candidates,
  onDispatchEnvelope,
  onBroughtBack,
  createRequestId = randomUUID,
  submitting,
  onBusyChange,
  onOpenChange,
}: Omit<BringBackConclusionDialogProps, "open"> & {
  readonly submitting: boolean;
  readonly onBusyChange: (busy: boolean) => void;
}) {
  const gt = useGT();
  const latest = candidates.at(-1);
  const [selectedId, setSelectedId] = useState(latest?.citedSource.sourceId);
  const [drafts, setDrafts] = useState(() => new Map<SourceRevisionRef["sourceId"], string>());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const selected =
    selectedId === undefined
      ? latest
      : candidates.find((candidate) => candidate.citedSource.sourceId === selectedId);
  const note = selected ? (drafts.get(selected.citedSource.sourceId) ?? selected.excerpt) : "";
  const canConfirm = !submitting && note.trim().length > 0 && onDispatchEnvelope !== undefined;
  const selectionLabel = !selected
    ? gt("Choose a reply")
    : selected === latest
      ? gt("Latest reply")
      : selected.excerpt;

  const handleConfirm = async () => {
    if (!canConfirm || !selected || !onDispatchEnvelope) return;
    onBusyChange(true);
    setErrorMessage(null);
    const outcome = await submitBringBackConclusion({
      domainState,
      forkConversationId,
      citedSource: selected.citedSource,
      note,
      onDispatchEnvelope,
      createRequestId,
    });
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
        <div data-slot="fork-return-heading">
          <DialogTitle>
            <T>Bring back conclusion</T>
          </DialogTitle>
          <span>
            {gt("Origin conversation")} · {originLabel}
          </span>
        </div>
      </DialogHeader>
      <DialogPanel>
        {latest ? (
          <div data-slot="fork-return-edit">
            <div data-slot="fork-return-source">
              <span>
                <T>Quoted reply</T>
              </span>
              {candidates.length > 1 || !selected ? (
                <Menu>
                  <MenuTrigger disabled={submitting} aria-label={gt("Choose a reply")}>
                    <span>
                      {botName} · {selectionLabel}
                    </span>
                    <CaretDown size={12} aria-hidden="true" />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuRadioGroup
                      value={selected?.citedSource.sourceId ?? ""}
                      onValueChange={(id) => {
                        const candidate = candidates.find(
                          (entry) => entry.citedSource.sourceId === id,
                        );
                        if (!candidate || submitting) return;
                        setSelectedId(candidate.citedSource.sourceId);
                        setErrorMessage(null);
                      }}
                    >
                      {candidates.toReversed().map((candidate) => (
                        <MenuRadioItem
                          key={candidate.turnItemId}
                          value={candidate.citedSource.sourceId}
                          closeOnClick
                        >
                          <span data-slot="fork-return-option">
                            <span>{candidate.excerpt.slice(0, 160)}</span>
                            <MenuRadioItemIndicator />
                          </span>
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              ) : (
                <span>
                  {botName} · {selectionLabel}
                </span>
              )}
            </div>
            {selected && (
              <Textarea
                key={selected.citedSource.sourceId}
                aria-label={gt("Conclusion excerpt")}
                rows={4}
                value={note}
                disabled={submitting}
                placeholder={gt("Summarize or edit the conclusion to bring back")}
                onChange={(event) => {
                  const id = selected.citedSource.sourceId;
                  const value = event.target.value;
                  setSelectedId(id);
                  setDrafts((current) => new Map(current).set(id, value));
                  setErrorMessage(null);
                }}
              />
            )}
            <DialogDescription>
              <T>The original reply will be linked. The Bot won't respond automatically.</T>
            </DialogDescription>
          </div>
        ) : (
          <DialogDescription>
            <T>
              Wait for a completed assistant reply in this Fork before bringing a conclusion back.
            </T>
          </DialogDescription>
        )}
        {(errorMessage || !onDispatchEnvelope) && (
          <div data-slot="fork-dialog-error" role="alert">
            <WarningCircle size={15} weight="fill" aria-hidden="true" />
            <span>{errorMessage ?? gt("Command dispatch is unavailable.")}</span>
          </div>
        )}
      </DialogPanel>
      <div data-slot="fork-return-actions">
        <Button variant="ghost-muted" disabled={submitting} onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        <Button
          data-slot="dialog-action"
          disabled={!canConfirm}
          aria-busy={submitting}
          onClick={() => void handleConfirm()}
        >
          {submitting ? (
            <>
              <Spinner size="xs" />
              <T>Bringing back…</T>
            </>
          ) : (
            <T>Bring back</T>
          )}
        </Button>
      </div>
    </>
  );
}
