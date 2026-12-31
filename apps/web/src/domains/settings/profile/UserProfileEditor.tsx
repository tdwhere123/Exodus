import {
  DEFAULT_USER_AVATAR_PRESET,
  USER_AVATAR_PRESET_IDS,
  formatUserAvatarPreset,
  parseUserAvatarPresetId,
} from "@exodus/contracts/host";
import { T, useGT } from "gt-react";
import { useRef } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { CaretLeft, CaretRight, Check, UploadSimple } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { SettingsGroup, SettingsSegmentedRow } from "../fields/SettingsFields";
import {
  formatHandle,
  UNKNOWN_METRIC,
  type ReplyStylePreference,
  type UserProfilePatch,
} from "../settingsTypes";
import { UserAvatar } from "./UserAvatar";
import { USER_AVATAR_PRESETS, userAvatarPresetDataUri } from "./userAvatarPresets";
import "./userProfileEditor.css";

export interface UserProfileEditorValue {
  readonly displayName: string;
  readonly handle: string;
  readonly bio: string;
  readonly avatarUrl?: string | null | undefined;
  readonly preferences: {
    readonly language: string;
    readonly replyStyle: ReplyStylePreference;
    readonly workingHours: string;
  };
}

export interface UserProfileEditorProps {
  readonly mode: "onboarding" | "account";
  readonly value: UserProfileEditorValue;
  readonly locale?: "zh" | "en" | undefined;
  readonly editable?: boolean | undefined;
  readonly avatarUploading?: boolean | undefined;
  readonly avatarError?: string | null | undefined;
  readonly onChange?: ((patch: UserProfilePatch) => void) | undefined;
  readonly onUploadAvatar?: (() => void) | undefined;
}

export function UserProfileEditor({
  mode,
  value,
  locale = "zh",
  editable = true,
  avatarUploading = false,
  avatarError = null,
  onChange,
  onUploadAvatar,
}: UserProfileEditorProps) {
  const gt = useGT();
  const listRef = useRef<HTMLDivElement | null>(null);
  const update = editable ? onChange : undefined;
  const activeAvatar = value.avatarUrl || DEFAULT_USER_AVATAR_PRESET;
  const activePresetId = parseUserAvatarPresetId(activeAvatar);
  const handle = formatHandle(value.handle);

  const replyStyles: Record<ReplyStylePreference, string> = {
    concise: gt("Concise"),
    balanced: gt("Balanced"),
    detailed: gt("Detailed"),
  };

  const stepPreset = (delta: -1 | 1) => {
    if (!update) return;
    const currentIndex = activePresetId ? USER_AVATAR_PRESET_IDS.indexOf(activePresetId) : 0;
    const nextIndex =
      (currentIndex + delta + USER_AVATAR_PRESET_IDS.length) % USER_AVATAR_PRESET_IDS.length;
    const nextId = USER_AVATAR_PRESET_IDS[nextIndex]!;
    update({ avatarUrl: formatUserAvatarPreset(nextId) });
    const button = listRef.current?.querySelector<HTMLButtonElement>(
      `[data-preset-id="${nextId}"]`,
    );
    button?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  };

  return (
    <div data-slot="user-profile-editor" data-mode={mode}>
      <div data-slot="user-profile-preview-stage">
        <div data-slot="user-profile-preview-ring">
          <UserAvatar
            avatar={activeAvatar}
            displayName={value.displayName}
            uploading={avatarUploading}
            onUploadAvatar={editable ? onUploadAvatar : undefined}
          />
        </div>
        {avatarUploading ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)"
            data-slot="personal-avatar-feedback"
            role="status"
          >
            <T>Updating avatar…</T>
          </span>
        ) : avatarError ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-error)"
            data-slot="personal-avatar-error"
            role="alert"
          >
            {avatarError}
          </span>
        ) : null}
      </div>

      <div data-slot="user-avatar-picker">
        <div data-slot="user-avatar-picker-header">
          <span data-slot="user-avatar-picker-label">
            <T>Avatar</T>
          </span>
          {editable && onUploadAvatar ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={avatarUploading}
              onClick={onUploadAvatar}
            >
              <UploadSimple size={13} weight="regular" aria-hidden="true" />
              <T>Upload image</T>
            </Button>
          ) : null}
        </div>
        <div data-slot="user-avatar-carousel" role="group" aria-label={gt("Gradient avatars")}>
          <button
            type="button"
            data-slot="user-avatar-nav"
            aria-label={gt("Previous avatar")}
            disabled={!update}
            onClick={() => stepPreset(-1)}
          >
            <CaretLeft size={14} weight="regular" aria-hidden="true" />
          </button>
          <div
            ref={listRef}
            data-slot="user-avatar-swatches"
            role="radiogroup"
            aria-label={gt("Avatar presets")}
          >
            {USER_AVATAR_PRESETS.map((preset) => {
              const selected = activePresetId === preset.id;
              const uri = userAvatarPresetDataUri(preset.value);
              const label = locale === "zh" ? preset.labelZh : preset.labelEn;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={label}
                  data-slot="user-avatar-swatch"
                  data-preset-id={preset.id}
                  data-selected={selected ? "true" : "false"}
                  disabled={!update}
                  onClick={() => update?.({ avatarUrl: preset.value })}
                >
                  {uri ? (
                    <img src={uri} alt="" data-slot="user-avatar-swatch-img" draggable={false} />
                  ) : null}
                  {selected ? (
                    <span data-slot="user-avatar-swatch-check" aria-hidden="true">
                      <Check size={10} weight="bold" />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-slot="user-avatar-nav"
            aria-label={gt("Next avatar")}
            disabled={!update}
            onClick={() => stepPreset(1)}
          >
            <CaretRight size={14} weight="regular" aria-hidden="true" />
          </button>
        </div>
      </div>

      <label data-slot="user-profile-field">
        <span data-slot="user-profile-field-label">
          <span>
            <T>Display name</T>
          </span>
          {mode === "onboarding" ? (
            <span data-slot="user-profile-field-hint">
              <T>Optional</T>
            </span>
          ) : null}
        </span>
        {update ? (
          <Input
            size="sm"
            aria-label={gt("Display name")}
            value={value.displayName}
            placeholder={gt("Personal profile")}
            onChange={(event) => update({ displayName: event.currentTarget.value })}
          />
        ) : (
          <span>{value.displayName || UNKNOWN_METRIC}</span>
        )}
      </label>

      {mode === "account" ? (
        <>
          <label data-slot="user-profile-field">
            <span data-slot="user-profile-field-label">
              <T>Handle</T>
            </span>
            {update ? (
              <Input
                size="sm"
                aria-label={gt("Handle")}
                value={value.handle}
                placeholder={gt("@handle")}
                onChange={(event) => update({ handle: event.currentTarget.value })}
              />
            ) : (
              <span>{handle || UNKNOWN_METRIC}</span>
            )}
          </label>

          <section className="grid min-w-0 gap-2.5" aria-label={gt("About me")}>
            <h2 className="m-0 text-(length:--ex-text-ui) font-medium">
              <T>About me</T>
            </h2>
            {update ? (
              <Textarea
                size="sm"
                rows={3}
                aria-label={gt("Bio")}
                value={value.bio}
                placeholder={gt("Short introduction")}
                onChange={(event) => update({ bio: event.currentTarget.value })}
              />
            ) : (
              <p className="m-0 whitespace-pre-wrap">{value.bio || UNKNOWN_METRIC}</p>
            )}
          </section>

          <SettingsGroup title={<T>Communication preferences</T>}>
            <FormRow
              label={gt("Preferred language")}
              control={
                update ? (
                  <Input
                    size="sm"
                    aria-label={gt("Preferred language")}
                    value={value.preferences.language}
                    placeholder={gt("Add")}
                    onChange={(event) =>
                      update({ preferences: { language: event.currentTarget.value } })
                    }
                  />
                ) : (
                  value.preferences.language || UNKNOWN_METRIC
                )
              }
            />
            <SettingsSegmentedRow<ReplyStylePreference>
              label={gt("Reply style")}
              value={value.preferences.replyStyle}
              items={[
                ["concise", replyStyles.concise],
                ["balanced", replyStyles.balanced],
                ["detailed", replyStyles.detailed],
              ]}
              disabled={!update}
              onValueChange={(replyStyle) => update?.({ preferences: { replyStyle } })}
            />
            <FormRow
              label={gt("Working hours")}
              control={
                update ? (
                  <Input
                    size="sm"
                    aria-label={gt("Working hours")}
                    value={value.preferences.workingHours}
                    placeholder={gt("Add")}
                    onChange={(event) =>
                      update({ preferences: { workingHours: event.currentTarget.value } })
                    }
                  />
                ) : (
                  value.preferences.workingHours || UNKNOWN_METRIC
                )
              }
            />
          </SettingsGroup>
        </>
      ) : null}
    </div>
  );
}
