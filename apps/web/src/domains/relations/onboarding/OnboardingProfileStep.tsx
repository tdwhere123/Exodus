import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  type UserProfile,
} from "@exodus/contracts/host";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";

import { UserProfileEditor } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import type { UserProfilePatch } from "~/domains/settings/settingsTypes";
import { CaretRight } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";

export function OnboardingProfileStep({
  locale,
  userProfile,
  userProfileLoaded,
  onSaveProfile,
  onAdvance,
  onTouched,
}: {
  readonly locale: "zh" | "en";
  readonly userProfile?: UserProfile | null | undefined;
  readonly userProfileLoaded: boolean;
  readonly onSaveProfile?: ((patch: UserProfilePatch) => Promise<void> | void) | undefined;
  readonly onAdvance: () => void;
  readonly onTouched: () => void;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [draft, setDraft] = useState<{ readonly displayName: string; readonly avatarUrl: string }>(
    () => ({
      displayName: userProfile?.displayName ?? "",
      avatarUrl: userProfile?.avatar || DEFAULT_USER_AVATAR_PRESET,
    }),
  );
  const [saving, setSaving] = useState(false);
  const [avatarError, setAvatarError] = useState<string | null>(null);

  const handlePatch = (patch: UserProfilePatch) => {
    onTouched();
    setAvatarError(null);
    setDraft((prev) => ({
      displayName: patch.displayName !== undefined ? patch.displayName : prev.displayName,
      avatarUrl:
        patch.avatarUrl === undefined
          ? prev.avatarUrl
          : patch.avatarUrl === null
            ? DEFAULT_USER_AVATAR_PRESET
            : patch.avatarUrl,
    }));
  };

  const handleFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.startsWith("data:image/")) {
        handlePatch({ avatarUrl: reader.result });
      } else {
        setAvatarError(gt("Could not read the selected image file."));
      }
    };
    reader.onerror = () => {
      setAvatarError(gt("Could not read the selected image file."));
    };
    reader.readAsDataURL(file);
  };

  const handleContinue = async () => {
    if (saving) return;
    onTouched();
    if (onSaveProfile) {
      setSaving(true);
      try {
        await onSaveProfile({
          displayName: draft.displayName.trim(),
          avatarUrl: draft.avatarUrl || DEFAULT_USER_AVATAR_PRESET,
        });
        setSaving(false);
      } catch (err) {
        setSaving(false);
        throw err;
      }
    }
    onAdvance();
  };

  return (
    <div data-slot="onboarding-profile-step">
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) handleFile(file);
        }}
      />
      <UserProfileEditor
        mode="onboarding"
        locale={locale}
        value={{
          displayName: draft.displayName,
          handle: userProfile?.handle ?? "",
          bio: userProfile?.bio ?? "",
          avatarUrl: draft.avatarUrl,
          preferences: userProfile?.preferences ?? DEFAULT_USER_PROFILE.preferences,
        }}
        editable={userProfileLoaded && !saving}
        avatarError={avatarError}
        onChange={handlePatch}
        onUploadAvatar={() => inputRef.current?.click()}
      />
      <div data-slot="onboarding-profile-footer">
        <span data-slot="onboarding-profile-note">
          <T>You can change this later in your profile</T>
        </span>
        <div data-slot="onboarding-profile-actions">
          <Button
            type="button"
            variant="ghost-muted"
            disabled={saving}
            onClick={() => {
              onTouched();
              onAdvance();
            }}
          >
            <T>Skip</T>
          </Button>
          <Button type="button" disabled={saving} onClick={() => void handleContinue()}>
            {saving ? <Spinner size="sm" /> : null}
            <T>Continue</T>
            <CaretRight size={14} weight="regular" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function OnboardingStepper({
  currentStep,
  stepNumber,
}: {
  readonly currentStep: "profile" | "model" | "create";
  readonly stepNumber: 1 | 2 | 3;
}) {
  const gt = useGT();
  return (
    <nav data-slot="onboarding-stepper" aria-label={gt("Onboarding steps")}>
      {(
        [
          { id: "profile", num: 1, label: <T>Your profile</T> },
          { id: "model", num: 2, label: <T>Connect model</T> },
          { id: "create", num: 3, label: <T>Create Bot</T> },
        ] as const
      ).map((item, idx) => {
        const active = currentStep === item.id;
        const completed = item.num < stepNumber;
        return (
          <div
            key={item.id}
            data-slot="onboarding-stepper-item"
            data-active={active ? "true" : "false"}
            data-completed={completed ? "true" : "false"}
          >
            {idx > 0 ? <span data-slot="onboarding-stepper-line" aria-hidden="true" /> : null}
            <span data-slot="onboarding-stepper-badge" aria-hidden="true">
              {item.num}
            </span>
            <span data-slot="onboarding-stepper-label">{item.label}</span>
          </div>
        );
      })}
    </nav>
  );
}
