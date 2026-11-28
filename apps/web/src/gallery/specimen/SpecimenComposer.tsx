import { useState } from "react";

import { ArrowUp, At, CaretDown, Check, Cpu, Microphone, Paperclip, Pause } from "~/ui/icons";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/ui/overlays/menu";
import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
import { ComposerSurface } from "~/ui/surfaces/ComposerSurface";

import { type Bilingual, COPY, pick, type SpecimenContext } from "./specimenData";

const MODELS = [
  { id: "claude-sonnet-4-5", modelName: "Claude Sonnet 4.5", provider: "Anthropic" },
  { id: "gpt-5.4", modelName: "GPT-5.4", provider: "OpenAI" },
  { id: "gemini-2.5-pro", modelName: "Gemini 2.5 Pro", provider: "Google" },
  { id: "claude-opus-4-5", modelName: "Claude Opus 4.5", provider: "Anthropic" },
] as const;

const EFFORTS: readonly { readonly id: string; readonly label: Bilingual }[] = [
  { id: "fast", label: { zh: "轻快", en: "Fast" } },
  { id: "balanced", label: { zh: "均衡", en: "Balanced" } },
  { id: "high", label: { zh: "深入", en: "High" } },
];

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
  const [modelId, setModelId] = useState<string>(MODELS[0].id);
  const [effortId, setEffortId] = useState<string>("balanced");
  const activeModel = MODELS.find((model) => model.id === modelId) ?? MODELS[0];
  const activeEffort = EFFORTS.find((effort) => effort.id === effortId) ?? EFFORTS[1]!;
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
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    data-sp="model-trigger"
                    aria-label={pick(COPY.defaultModel, locale)}
                  />
                }
              >
                <Cpu aria-hidden size={14} weight="regular" />
                <span>{activeModel.modelName}</span>
                <CaretDown aria-hidden size={10} weight="bold" />
              </MenuTrigger>
              <MenuPopup align="start" side="top" sideOffset={8}>
                {MODELS.map((model) => (
                  <MenuItem key={model.id} onClick={() => setModelId(model.id)}>
                    <span data-sp="picker-item-main">{model.modelName}</span>
                    <span data-sp="picker-item-sub">{model.provider}</span>
                    {model.id === modelId ? <Check aria-hidden size={13} /> : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    data-sp="effort-trigger"
                    aria-label={pick({ zh: "推理强度", en: "Reasoning effort" }, locale)}
                  />
                }
              >
                <span>{pick(activeEffort.label, locale)}</span>
                <CaretDown aria-hidden size={10} weight="bold" />
              </MenuTrigger>
              <MenuPopup align="start" side="top" sideOffset={8}>
                {EFFORTS.map((effort) => (
                  <MenuItem key={effort.id} onClick={() => setEffortId(effort.id)}>
                    <span data-sp="picker-item-main">{pick(effort.label, locale)}</span>
                    {effort.id === effortId ? <Check aria-hidden size={13} /> : null}
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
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
