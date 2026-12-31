import { useGT } from "gt-react";
import { useState } from "react";

import { UploadSimple } from "~/ui/icons";
import { resolveInitials } from "../settingsTypes";
import { MarbleAvatar } from "./MarbleAvatar";
import { getUserAvatarPreset, resolveRenderableUserAvatarSrc } from "./userAvatarPresets";

export interface UserAvatarProps {
  readonly avatar?: string | null | undefined;
  readonly displayName?: string | undefined;
  readonly className?: string | undefined;
  readonly uploading?: boolean | undefined;
  readonly onUploadAvatar?: (() => void) | undefined;
  readonly slot?: string | undefined;
}

export function UserAvatar({
  avatar,
  displayName = "",
  className,
  uploading = false,
  onUploadAvatar,
  slot = "personal-avatar-shell",
}: UserAvatarProps) {
  const gt = useGT();
  const [failedSrc, setFailedSrc] = useState<string>();
  const preset = getUserAvatarPreset(avatar);
  const src = preset ? null : resolveRenderableUserAvatarSrc(avatar);

  return (
    <div
      className={`group/avatar relative grid aspect-square place-items-center overflow-hidden rounded-full border-0 bg-(--ex-surface-subtle) ${uploading ? "opacity-72" : ""} ${className ?? ""}`}
      data-slot={slot}
      data-uploading={uploading ? "" : undefined}
    >
      {preset ? (
        <MarbleAvatar preset={preset.value} slot="personal-avatar-image" />
      ) : src && src !== failedSrc ? (
        <img
          src={src}
          alt=""
          className="h-full w-full object-cover"
          data-slot="personal-avatar-image"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span
          className="text-(length:--ex-text-display) font-medium text-(--ex-accent)"
          aria-hidden="true"
          data-slot="personal-avatar-monogram"
        >
          {resolveInitials(displayName)}
        </span>
      )}
      {onUploadAvatar ? (
        <button
          type="button"
          className="absolute inset-0 grid cursor-pointer place-items-center border-0 bg-black/20 text-white opacity-0 transition-opacity duration-(--ex-duration-micro) ease-(--ex-ease-crisp) group-hover/avatar:opacity-100 focus-visible:opacity-100"
          data-slot="personal-avatar-upload"
          aria-label={uploading ? gt("Uploading avatar") : gt("Upload avatar")}
          disabled={uploading}
          onClick={onUploadAvatar}
        >
          <UploadSimple size={18} weight="regular" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
