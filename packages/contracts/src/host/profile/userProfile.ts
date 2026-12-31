import * as Schema from "effect/Schema";

export const USER_AVATAR_PRESET_IDS = [
  "celadon-mist",
  "warm-apricot",
  "sage-dusk",
  "ocean-glass",
  "soft-lavender",
  "morning-sand",
  "slate-sky",
  "rose-quartz",
] as const;

export type UserAvatarPresetId = (typeof USER_AVATAR_PRESET_IDS)[number];

export const DEFAULT_USER_AVATAR_PRESET_ID: UserAvatarPresetId = "celadon-mist";
export const USER_AVATAR_PRESET_PREFIX = "preset:";
export const DEFAULT_USER_AVATAR_PRESET = `${USER_AVATAR_PRESET_PREFIX}${DEFAULT_USER_AVATAR_PRESET_ID}` as const;
export const MAX_USER_AVATAR_DATA_URL_LENGTH = 512_000;

export function formatUserAvatarPreset(id: UserAvatarPresetId): `preset:${UserAvatarPresetId}` {
  return `${USER_AVATAR_PRESET_PREFIX}${id}`;
}

export function parseUserAvatarPresetId(value: string | null | undefined): UserAvatarPresetId | null {
  if (!value || !value.startsWith(USER_AVATAR_PRESET_PREFIX)) return null;
  const candidate = value.slice(USER_AVATAR_PRESET_PREFIX.length);
  return (USER_AVATAR_PRESET_IDS as ReadonlyArray<string>).includes(candidate)
    ? (candidate as UserAvatarPresetId)
    : null;
}

export function isUserAvatarPreset(value: string | null | undefined): boolean {
  return parseUserAvatarPresetId(value) !== null;
}

export function isValidUserAvatarDataUrl(value: string): boolean {
  return (
    value.length <= MAX_USER_AVATAR_DATA_URL_LENGTH &&
    /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value)
  );
}

export function isValidUserAvatarValue(value: string): boolean {
  return value === "" || isUserAvatarPreset(value) || isValidUserAvatarDataUrl(value);
}

export const UserReplyStyle = Schema.Literals(["concise", "balanced", "detailed"]);
export type UserReplyStyle = typeof UserReplyStyle.Type;

export const UserProfilePreferences = Schema.Struct({
  language: Schema.String,
  replyStyle: UserReplyStyle,
  workingHours: Schema.String,
});
export type UserProfilePreferences = typeof UserProfilePreferences.Type;

export const UserProfile = Schema.Struct({
  displayName: Schema.String,
  handle: Schema.String,
  bio: Schema.String,
  avatar: Schema.String,
  preferences: UserProfilePreferences,
  updatedAt: Schema.NullOr(Schema.String),
});
export type UserProfile = typeof UserProfile.Type;

export const DEFAULT_USER_PROFILE: UserProfile = {
  displayName: "",
  handle: "",
  bio: "",
  avatar: DEFAULT_USER_AVATAR_PRESET,
  preferences: {
    language: "",
    replyStyle: "balanced",
    workingHours: "",
  },
  updatedAt: null,
};

export const UserProfilePreferencesPatch = Schema.Struct({
  language: Schema.optionalKey(Schema.String),
  replyStyle: Schema.optionalKey(UserReplyStyle),
  workingHours: Schema.optionalKey(Schema.String),
});
export type UserProfilePreferencesPatch = typeof UserProfilePreferencesPatch.Type;

export const UpdateUserProfileInput = Schema.Struct({
  displayName: Schema.optionalKey(Schema.String),
  handle: Schema.optionalKey(Schema.String),
  bio: Schema.optionalKey(Schema.String),
  avatar: Schema.optionalKey(Schema.NullOr(Schema.String)),
  preferences: Schema.optionalKey(UserProfilePreferencesPatch),
});
export type UpdateUserProfileInput = typeof UpdateUserProfileInput.Type;

export class UserProfileError extends Schema.TaggedError<
  UserProfileError,
  { readonly brand: unique symbol }
>()("UserProfileError", {
  message: Schema.String,
  detail: Schema.optionalKey(Schema.String),
}) {}
