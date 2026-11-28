import { useState } from "react";

import { ArrowUp, At, Microphone, Paperclip, Pause } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { SpecimenModelPicker } from "./composer/SpecimenModelPicker";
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

/**
 * The floating frosted island: T3 Code unified model + effort control,
 * attach/mention icons, dictation and send; zero coding chrome on daily chat.
 */
export function SpecimenComposer({
  context,
  recipientName,
  scope = "main",
  onSend,
}: {
  readonly context: SpecimenContext;
  readonly recipientName: string;
  readonly scope?: "main" | "fork";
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
            <SpecimenModelPicker
              models={context.models}
              locale={locale}
              recipientName={recipientName}
              scope={scope}
              onOpenSettings={() => context.onOpenSettingsSection?.("models")}
            />
            <span data-sp="composer-divider" aria-hidden />
            <button type="button" data-sp="icon-btn" aria-label={pick(COPY.attach, locale)}>
              <Paperclip aria-hidden size={16} />
            </button>
            <button type="button" data-sp="icon-btn" aria-label={pick(COPY.mention, locale)}>
              <At aria-hidden size={16} />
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
