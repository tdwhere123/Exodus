import {
  BotVoiceProfile,
  BotVoiceProvider,
  type BotVoiceProvider as VoiceProvider,
} from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useId, useState } from "react";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { OptionPicker } from "../CreateBotModal";
import type { BotVoiceSettingsProps } from "../botConfigTypes";

const isVoiceProfile = Schema.is(BotVoiceProfile);
const isVoiceProvider = Schema.is(BotVoiceProvider);

function sameVoice(previous: BotVoiceProfile | null, next: BotVoiceProfile | null): boolean {
  return (
    previous === next ||
    (previous !== null &&
      next !== null &&
      previous.provider === next.provider &&
      previous.voiceId === next.voiceId &&
      previous.rate === next.rate &&
      previous.autoSpeak === next.autoSpeak)
  );
}

export function BotVoiceSettings({ profile, disabled, saving, onSave }: BotVoiceSettingsProps) {
  const gt = useGT();
  const voiceId = useId();
  const speedId = useId();
  const [provider, setProvider] = useState<VoiceProvider | null>(profile?.provider ?? null);
  const [name, setName] = useState(profile?.voiceId ?? "");
  const [speed, setSpeed] = useState(String(profile?.rate ?? 1));
  const controlsDisabled = disabled || saving;
  const cloud = provider !== null && provider !== "system" && provider !== "local";
  const speedSupported = provider !== "elevenlabs";
  const draft =
    provider === null
      ? null
      : {
          provider,
          voiceId: name.trim(),
          rate: speedSupported ? Number(speed) : (profile?.rate ?? 1),
          autoSpeak: profile?.autoSpeak ?? false,
        };
  const valid = draft === null || isVoiceProfile(draft);
  const saved = sameVoice(profile, draft);

  return (
    <FormSection
      title={<T>Bot voice</T>}
      description={<T>Choose a voice for reading this Bot’s replies aloud.</T>}
    >
      {disabled && (
        <p data-relation="relation-note">
          <T>Voice settings are read-only here.</T>
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!controlsDisabled && !saved && valid) onSave(draft);
        }}
      >
        <InsetGroup>
          <FormRow
            label={<T>Speech source</T>}
            description={
              provider === null ? undefined : cloud ? (
                <T>The provider needs credentials configured on this host.</T>
              ) : (
                <T>This host needs a speech command configured for system or local voices.</T>
              )
            }
            control={
              <OptionPicker
                label={gt("Voice provider")}
                options={[
                  { id: "system", name: gt("System") },
                  { id: "local", name: gt("Local") },
                  { id: "openai", name: "OpenAI" },
                  { id: "openrouter", name: "OpenRouter" },
                  { id: "elevenlabs", name: "ElevenLabs" },
                ]}
                value={provider}
                disabled={controlsDisabled}
                emptyLabel={gt("No voice")}
                onChange={(next) => {
                  if (next === provider) return;
                  if (next === null || isVoiceProvider(next)) {
                    setProvider(next);
                    setName(next === profile?.provider ? profile.voiceId : "");
                    setSpeed(String(profile?.rate ?? 1));
                  }
                }}
              />
            }
          />
          {provider !== null && (
            <>
              <FormRow
                htmlFor={voiceId}
                label={<T>Voice ID</T>}
                description={<T>Enter the exact ID from the speech provider or local host.</T>}
                control={
                  <Input
                    id={voiceId}
                    size="sm"
                    required
                    maxLength={160}
                    value={name}
                    disabled={controlsDisabled}
                    onChange={(event) => setName(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                }
              />
              {speedSupported ? (
                <FormRow
                  htmlFor={speedId}
                  label={<T>Speaking speed</T>}
                  description={<T>From 0.5× to 2×. Normal speed is 1×.</T>}
                  control={
                    <Input
                      id={speedId}
                      size="sm"
                      type="number"
                      inputMode="decimal"
                      min={0.5}
                      max={2}
                      step="any"
                      required
                      value={speed}
                      disabled={controlsDisabled}
                      onChange={(event) => setSpeed(event.target.value)}
                    />
                  }
                />
              ) : (
                <FormRow
                  label={<T>Speaking speed</T>}
                  description={<T>ElevenLabs uses the provider’s default speed.</T>}
                />
              )}
            </>
          )}
          {profile !== null || draft !== null ? (
            <FormRow
              label={<T>Voice profile</T>}
              control={
                <Button
                  type="submit"
                  variant="outline"
                  size="sm"
                  disabled={controlsDisabled || !valid || saved}
                >
                  {draft === null ? <T>Remove voice</T> : <T>Save voice</T>}
                </Button>
              }
            />
          ) : null}
        </InsetGroup>
      </form>
    </FormSection>
  );
}
