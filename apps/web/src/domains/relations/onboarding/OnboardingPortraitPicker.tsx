import { T, useGT } from "gt-react";
import { useRef } from "react";
import type { NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { UploadSimple, X } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { PortraitChoices } from "../avatar/PortraitChoices";
import { lookFromDraft } from "../avatar/botLookDraft";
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
  const selected = portrait.kind === "neighbor" ? lookFromDraft(portrait) : null;

  return (
    <fieldset data-slot="onboarding-portrait-picker" disabled={disabled}>
      <legend>
        <T>Portrait</T>
      </legend>
      <PortraitChoices selected={selected} disabled={disabled} onPick={onPickNeighbor} showNames />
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
