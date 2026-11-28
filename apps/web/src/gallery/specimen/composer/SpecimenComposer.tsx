import { ArrowUp, Microphone, Paperclip, Pause } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { SpecimenModelPicker } from "./SpecimenModelPicker";
import { COPY, type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

const COMPOSER_HINT = {
  zh: "和 {name} 说点什么… @ 提及邻居或文件",
  en: "Message {name}… @ mention a neighbor or file",
} as const;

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
 * Floating frosted composer island matching T3 Code's calm footer rhythm:
 * left attach icon, flexible spacer, right unified model + effort control, dictation, and send.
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
  const draft = context.drafts[recipientName] ?? "";
  const setDraft = (text: string) => context.setDraft(recipientName, text);
  const placeholder = pick(COMPOSER_HINT, locale).replace("{name}", recipientName);
  const attachLabel = pick(COPY.attach, locale);
  const dictateLabel = pick(COPY.dictate, locale);
  const sendLabel = pick(COPY.send, locale);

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
            <Tooltip>
              <TooltipTrigger
                render={
                  <button type="button" data-sp="composer-icon-btn" aria-label={attachLabel} />
                }
              >
                <Paperclip aria-hidden size={17} />
              </TooltipTrigger>
              <TooltipPopup side="top" sideOffset={8}>
                {attachLabel}
              </TooltipPopup>
            </Tooltip>
            <span data-sp="composer-spacer" />
            <div data-sp="composer-trail">
              <SpecimenModelPicker
                models={context.models}
                locale={locale}
                recipientName={recipientName}
                scope={scope}
                onOpenSettings={() => context.onOpenSettingsSection?.("models")}
              />
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button type="button" data-sp="composer-icon-btn" aria-label={dictateLabel} />
                  }
                >
                  <Microphone aria-hidden size={17} />
                </TooltipTrigger>
                <TooltipPopup side="top" sideOffset={8}>
                  {dictateLabel}
                </TooltipPopup>
              </Tooltip>
              <button
                type="button"
                data-sp="send"
                aria-label={sendLabel}
                disabled={draft.trim().length === 0}
                onClick={submit}
              >
                <ArrowUp aria-hidden size={16} weight="bold" />
              </button>
            </div>
          </div>
        </ComposerSurface.Main>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
}
