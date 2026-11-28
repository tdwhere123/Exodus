import { useState } from "react";

import { ArrowUp, At, CaretDown, Cpu, Microphone, Paperclip, Pause } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { COPY, pick, type SpecimenContext } from "./specimenData";

function PausedQueueBanner({ context }: { readonly context: SpecimenContext }) {
  const { locale } = context;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="warning" data-testid="specimen-paused-queue">
        <ComposerBanner.Row>
          <ComposerBanner.Icon data-sp="banner-icon">
            <Pause weight="fill" />
          </ComposerBanner.Icon>
          <ComposerBanner.Content data-sp="banner-text">
            {pick(COPY.queueStopped, locale)}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            <Button
              size="xs"
              variant="ghost"
              className="h-6 px-2 text-xs"
              onClick={() => context.onQueuePausedChange(false)}
            >
              {pick(COPY.queueResume, locale)}
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              className="h-6 px-2 text-xs"
              onClick={() => context.onQueuePausedChange(false)}
            >
              {pick(COPY.queueClear, locale)}
            </Button>
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}

/** The floating frosted island: attach, mention, model capsule, dictation and send; zero coding chrome. */
export function SpecimenComposer({
  context,
  recipientName,
  onSend,
}: {
  readonly context: SpecimenContext;
  readonly recipientName: string;
  readonly onSend?: (text: string) => void;
}) {
  const { locale } = context;
  const [draft, setDraft] = useState("");
  const placeholder = pick(COPY.composerPlaceholder, locale).replace("{name}", recipientName);
  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSend?.(trimmed);
    setDraft("");
  };
  return (
    <ComposerSurface.Shell data-sp="composer" data-testid="specimen-composer">
      <ComposerBanner.Stack
        items={
          context.queuePaused
            ? [{ id: "paused-queue", content: <PausedQueueBanner context={context} /> }]
            : []
        }
      />
      <ComposerSurface.Host>
        <ComposerSurface.Main>
          <textarea
            data-sp="composer-input"
            rows={2}
            value={draft}
            placeholder={placeholder}
            aria-label={placeholder}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div data-sp="composer-row">
            <button type="button" data-sp="icon-btn" aria-label={pick(COPY.attach, locale)}>
              <Paperclip aria-hidden size={16} />
            </button>
            <button type="button" data-sp="icon-btn" aria-label={pick(COPY.mention, locale)}>
              <At aria-hidden size={16} />
            </button>
            <button type="button" data-sp="capsule">
              <Cpu aria-hidden size={13} weight="light" />
              <span data-sp="capsule-model">sonnet-4.5</span>
              <span aria-hidden data-sp="capsule-sep">
                ·
              </span>
              <span>{pick(COPY.modelCapsule, locale)}</span>
              <CaretDown aria-hidden size={10} weight="bold" />
            </button>
            <span data-sp="composer-spacer" />
            <button type="button" data-sp="icon-btn" aria-label={pick(COPY.dictate, locale)}>
              <Microphone aria-hidden size={16} />
            </button>
            <button
              type="button"
              data-sp="send"
              aria-label={pick(COPY.send, locale)}
              disabled={draft.trim().length === 0}
              onClick={submit}
            >
              <ArrowUp aria-hidden size={15} weight="bold" />
            </button>
          </div>
        </ComposerSurface.Main>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
}
