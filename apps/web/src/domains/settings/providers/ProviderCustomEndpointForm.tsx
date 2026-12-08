import { T, useGT, Var } from "gt-react";
import { motion, type Transition } from "motion/react";
import type { FormEvent } from "react";

import { ProviderMark } from "~/ui/brand/ProviderMark";
import { CaretRight } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";

import { MaskedSecretField } from "./MaskedSecretField";
import {
  CUSTOM_ENDPOINT_PRESETS,
  type CustomEndpointFormDraft,
  type UpstreamProviderAuthItem,
} from "./providerAuthModel";

export function ProviderCustomEndpointForm({
  provider,
  endpointDraft,
  endpointKeyVisible,
  advancedOpen,
  pillTransition,
  savedNote,
  isBusy,
  updateDraft,
  onToggleKeyVisibility,
  onToggleAdvanced,
  onSubmit,
}: {
  readonly provider: Pick<UpstreamProviderAuthItem, "id" | "customProviderId">;
  readonly endpointDraft: CustomEndpointFormDraft;
  readonly endpointKeyVisible: boolean;
  readonly advancedOpen: boolean;
  readonly pillTransition: Transition;
  readonly savedNote: string | null;
  readonly isBusy: boolean;
  readonly updateDraft: (patch: Partial<CustomEndpointFormDraft>) => void;
  readonly onToggleKeyVisibility: () => void;
  readonly onToggleAdvanced: () => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}) {
  const gt = useGT();
  const preset = CUSTOM_ENDPOINT_PRESETS.find((item) => item.id === endpointDraft.presetId);
  const canSubmitEndpoint =
    Boolean((provider.customProviderId ?? endpointDraft.providerId).trim()) &&
    endpointDraft.baseUrl.trim().length > 0 &&
    endpointDraft.modelId.trim().length > 0;

  return (
    <form data-slot="provider-endpoint-form" onSubmit={(e) => void onSubmit(e)}>
      {!provider.customProviderId ? (
        <div role="group" aria-label={gt("Endpoint presets")} data-slot="provider-presets-row">
          {CUSTOM_ENDPOINT_PRESETS.map((preset) => {
            const activePreset = endpointDraft.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-slot="provider-preset-link"
                data-testid={`endpoint-preset-${preset.id}`}
                aria-pressed={activePreset}
                onClick={() =>
                  updateDraft({
                    presetId: preset.id,
                    providerId: preset.providerId,
                    baseUrl: preset.baseUrl,
                    modelId: preset.modelId,
                    modelName: preset.modelName,
                    supportsImages: undefined,
                    contextWindow: preset.contextWindow,
                    maxTokens: preset.maxTokens,
                    reasoning: preset.reasoning,
                  })
                }
              >
                {activePreset ? (
                  <motion.span
                    aria-hidden="true"
                    layoutId={`provider-preset-pill-${provider.id}`}
                    data-slot="provider-method-pill"
                    transition={pillTransition}
                  />
                ) : null}
                <span data-slot="provider-preset-content">
                  {preset.markId ? <ProviderMark id={preset.markId} size={13} /> : null}
                  <span>{preset.id === "custom" ? <T>Custom</T> : preset.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div data-slot="provider-custom-card">
        <div data-slot="provider-custom-grid">
          {!provider.customProviderId ? (
            <label data-slot="provider-field">
              <span data-slot="provider-field-label">
                <T>Provider ID</T>
              </span>
              <Input
                size="compact"
                font="mono"
                autoComplete="off"
                spellCheck={false}
                value={endpointDraft.providerId}
                onValueChange={(providerId) => updateDraft({ providerId })}
                placeholder={gt("e.g. ollama")}
              />
            </label>
          ) : null}
          <label data-slot="provider-field">
            <span data-slot="provider-field-label">
              <T>Model ID</T>
            </span>
            <Input
              size="compact"
              font="mono"
              autoComplete="off"
              spellCheck={false}
              value={endpointDraft.modelId}
              onValueChange={(modelId) =>
                updateDraft({
                  modelId,
                  // A preset label describes the preset model, not another model at this endpoint.
                  ...(preset &&
                  endpointDraft.modelId.trim() === preset.modelId &&
                  endpointDraft.modelName.trim() === preset.modelName &&
                  modelId.trim() !== preset.modelId
                    ? { modelName: "" }
                    : {}),
                })
              }
              placeholder={gt("qwen2.5-coder:14b")}
            />
          </label>
          <label data-slot="provider-field">
            <span data-slot="provider-field-label">
              <T>Base URL</T>
            </span>
            <Input
              size="compact"
              font="mono"
              autoComplete="off"
              spellCheck={false}
              value={endpointDraft.baseUrl}
              onValueChange={(baseUrl) => updateDraft({ baseUrl })}
              placeholder={gt("http://127.0.0.1:11434/v1")}
            />
          </label>
          <label data-slot="provider-field">
            <span data-slot="provider-field-label">
              <T>API key (optional)</T>
            </span>
            <MaskedSecretField
              value={endpointDraft.apiKey}
              visible={endpointKeyVisible}
              placeholder={gt("Optional for local endpoints")}
              onValueChange={(nextKey) => updateDraft({ apiKey: nextKey })}
              onToggleVisible={onToggleKeyVisibility}
            />
          </label>
        </div>

        <div data-slot="provider-advanced-toggle-row">
          <button
            type="button"
            data-slot="provider-plain-action"
            aria-expanded={advancedOpen}
            onClick={onToggleAdvanced}
          >
            <CaretRight
              size={11}
              weight="regular"
              aria-hidden="true"
              data-slot="provider-disclosure-caret"
              data-expanded={advancedOpen ? "" : undefined}
            />
            <span>
              <T>Advanced options</T>
            </span>
          </button>
        </div>

        <RevealDisclosure open={advancedOpen}>
          <div data-slot="provider-advanced-body">
            <div data-slot="provider-advanced-grid">
              <label data-slot="provider-field">
                <span data-slot="provider-field-label">
                  <T>Display name</T>
                </span>
                <Input
                  size="compact"
                  value={endpointDraft.modelName}
                  onValueChange={(modelName) => updateDraft({ modelName })}
                  placeholder={gt("Optional label")}
                />
              </label>
              <label data-slot="provider-field">
                <span data-slot="provider-field-label">
                  <T>Context window</T>
                </span>
                <Input
                  size="compact"
                  font="mono"
                  value={endpointDraft.contextWindow}
                  onValueChange={(contextWindow) => updateDraft({ contextWindow })}
                />
              </label>
              <label data-slot="provider-field">
                <span data-slot="provider-field-label">
                  <T>Max tokens</T>
                </span>
                <Input
                  size="compact"
                  font="mono"
                  value={endpointDraft.maxTokens}
                  onValueChange={(maxTokens) => updateDraft({ maxTokens })}
                />
              </label>
            </div>
            <div data-slot="provider-reasoning-row">
              <span data-slot="provider-field-label">
                <T>Extended reasoning</T>
              </span>
              <Switch
                size="sm"
                checked={endpointDraft.reasoning}
                aria-label={gt("Extended reasoning")}
                onCheckedChange={(reasoning) => updateDraft({ reasoning })}
              />
            </div>
            <div data-slot="provider-reasoning-row">
              <span data-slot="provider-field-label">
                <T>Image input</T>
              </span>
              <Switch
                size="sm"
                checked={endpointDraft.supportsImages === true}
                aria-label={gt("Image input")}
                onCheckedChange={(supportsImages) => updateDraft({ supportsImages })}
              />
            </div>
          </div>
        </RevealDisclosure>
      </div>

      <div data-slot="provider-custom-footer">
        <span data-slot="provider-tray-note">
          {savedNote ?? (
            <T>
              OpenAI-compatible <Var>/v1</Var> endpoint
            </T>
          )}
        </span>
        <Button
          type="submit"
          size="xs"
          variant={canSubmitEndpoint ? "default" : "secondary"}
          data-testid="save-custom-endpoint-button"
          disabled={!canSubmitEndpoint || isBusy}
        >
          <T>Save endpoint</T>
        </Button>
      </div>
    </form>
  );
}
