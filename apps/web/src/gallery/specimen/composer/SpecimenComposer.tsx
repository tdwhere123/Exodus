import type { ReactNode } from "react";
import { ArrowUp, Microphone, Paperclip, Pause, X } from "~/ui/icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/ui/overlays/tooltip";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner, type ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { SpecimenModelPicker } from "./SpecimenModelPicker";
import { COPY, type SpecimenContext } from "../specimenData";
import { pick } from "../i18n/localizedCopy";

const COMPOSER_HINT = {
  zh: "和 {name} 说点什么… @ 提及邻居或文件",
  en: "Message {name}… @ mention a neighbor or file",
} as const;

function PausedQueueBanner({
  context,
  onResume,
}: {
  readonly context: SpecimenContext;
  onResume?: (() => void) | undefined;
}) {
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
              onClick={() => {
                onResume?.();
                context.onQueuePausedChange(false);
              }}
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
  recipientBar,
  extraBanners,
  scope = "main",
  onSend,
  onResume,
}: {
  readonly context: SpecimenContext;
  readonly recipientName: string;
  readonly recipientBar?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[];
  readonly scope?: "main" | "fork";
  readonly onResume?: () => void;
  readonly onSend?: (text: string) => void;
}) {
  const { locale } = context;
  const draft = context.drafts[context.draftKey] ?? "";
  const references = context.activity.references[context.draftKey] ?? [];
  const setDraft = (text: string) => context.setDraft(context.draftKey, text);
  const placeholder = pick(COMPOSER_HINT, locale).replace("{name}", recipientName);
  const attachLabel = pick(COPY.attach, locale);
  const dictateLabel = pick(COPY.dictate, locale);
  const sendLabel = pick(COPY.send, locale);

  const submit = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onSend?.(trimmed);
    for (const ref of references) context.activity.removeReference(context.draftKey, ref);
    setDraft("");
  };

  return (
    <ComposerSurface.Shell data-sp="composer" data-testid="specimen-composer">
      {recipientBar}
      <ComposerBanner.Stack
        items={[
          ...(extraBanners ?? []),
          ...(context.queuePaused
            ? [
                {
                  id: "paused-queue",
                  content: <PausedQueueBanner context={context} onResume={onResume} />,
                },
              ]
            : []),
        ]}
      />
      <ComposerSurface.Host>
        <ComposerSurface.Main>
          {references.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-4 pt-3">
              {references.map((label) => (
                <button
                  key={label}
                  type="button"
                  className="inline-flex max-w-full items-center gap-1.5 rounded-(--ex-radius-pill) border border-(--ex-border) bg-(--ex-surface-subtle) px-2.5 py-0.5 text-xs text-(--ex-text-muted) hover:text-(--ex-text)"
                  aria-label={pick({ zh: "移除引用 ", en: "Remove reference " }, locale) + label}
                  onClick={() => context.activity.removeReference(context.draftKey, label)}
                >
                  <span className="truncate">{label}</span>
                  <X size={12} aria-hidden="true" className="shrink-0" />
                </button>
              ))}
            </div>
          )}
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
