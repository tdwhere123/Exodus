import { T, useGT } from "gt-react";
import { useRef } from "react";
import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { Check, UploadSimple, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { NeighborAvatar } from "../avatar/NeighborAvatar";
import type { OnboardingPortraitDraft } from "./onboardingTypes";

export function OnboardingPortraitPicker({
  portrait,
  disabled,
  onPickNeighbor,
  onUploadFile,
  onResetPortrait,
  onUploadError,
}: {
  readonly portrait: OnboardingPortraitDraft;
  readonly disabled: boolean;
  readonly onPickNeighbor: (id: NeighborAvatarId) => void;
  readonly onUploadFile: (file: File) => void;
  readonly onResetPortrait: () => void;
  readonly onUploadError: (message: string) => void;
}) {
  const gt = useGT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const selectedId = portrait.kind === "neighbor" ? portrait.id : null;

  return (
    <fieldset data-slot="onboarding-portrait-picker" disabled={disabled}>
      <legend>
        <T>Portrait</T>
      </legend>
      <div data-slot="onboarding-portrait-grid">
        {NEIGHBOR_AVATARS.map((avatar) => (
          <button
            key={avatar.id}
            type="button"
            data-slot="onboarding-portrait-option"
            aria-label={gt("{name} portrait", { name: avatar.displayName })}
            aria-pressed={selectedId === avatar.id}
            disabled={disabled}
            onClick={() => onPickNeighbor(avatar.id)}
          >
            <NeighborAvatar
              surface="picker"
              avatar={avatar.id}
              name={avatar.displayName}
              variant="headshot"
              size={38}
            />
            {selectedId === avatar.id ? (
              <span data-slot="onboarding-portrait-selected" aria-hidden="true">
                <Check size={9} weight="bold" />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div data-slot="onboarding-upload-row">
        <input
          ref={fileInputRef}
          hidden
          type="file"
          accept="image/*"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            if (!file.type.startsWith("image/")) {
              onUploadError(gt("Choose an image file for the portrait."));
              return;
            }
            onUploadFile(file);
          }}
        />
        <Button
          type="button"
          variant="secondary"
          size="compact"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
        >
          <UploadSimple size={14} weight="regular" aria-hidden="true" />
          <T>Upload portrait</T>
        </Button>
        {portrait.kind === "upload" ? (
          <>
            <span data-slot="onboarding-upload-name">{portrait.fileName}</span>
            <Button
              type="button"
              variant="ghost-muted"
              size="compact"
              disabled={disabled}
              onClick={onResetPortrait}
            >
              <X size={13} weight="regular" aria-hidden="true" />
              <T>Reset</T>
            </Button>
          </>
        ) : null}
      </div>
    </fieldset>
  );
}
