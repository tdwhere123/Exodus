import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  UserProfileError,
  isValidUserAvatarValue,
  type UpdateUserProfileInput,
  type UserProfile,
  type UserReplyStyle,
} from "@exodus/contracts/host";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

interface UserProfileRow {
  readonly display_name: string;
  readonly handle: string;
  readonly bio: string;
  readonly avatar: string;
  readonly preferred_language: string;
  readonly reply_style: UserReplyStyle;
  readonly working_hours: string;
  readonly updated_at: string | null;
}

function rowToUserProfile(row: UserProfileRow | undefined): UserProfile {
  if (!row) return DEFAULT_USER_PROFILE;
  return {
    displayName: row.display_name,
    handle: row.handle,
    bio: row.bio,
    avatar: isValidUserAvatarValue(row.avatar) ? row.avatar : DEFAULT_USER_AVATAR_PRESET,
    preferences: {
      language: row.preferred_language,
      replyStyle: row.reply_style,
      workingHours: row.working_hours,
    },
    updatedAt: row.updated_at,
  };
}

export interface UserProfileStoreShape {
  readonly getProfile: () => Effect.Effect<UserProfile, UserProfileError>;
  readonly updateProfile: (
    input: UpdateUserProfileInput,
  ) => Effect.Effect<UserProfile, UserProfileError>;
}

export class UserProfileStore extends Context.Service<
  UserProfileStore,
  UserProfileStoreShape
>()("@exodus/server/host/profile/UserProfileStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const readRow = Effect.fn("UserProfileStore.readRow")(function* () {
    const rows = yield* sql<UserProfileRow>`
      SELECT
        display_name,
        handle,
        bio,
        avatar,
        preferred_language,
        reply_style,
        working_hours,
        updated_at
      FROM exodus_user_profile
      WHERE owner = 'user'
    `.pipe(
      Effect.mapError(
        (cause) =>
          new UserProfileError({
            message: "Failed to read user profile.",
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      ),
    );
    return rows[0];
  });

  const getProfile = Effect.fn("UserProfileStore.getProfile")(function* () {
    const row = yield* readRow();
    return rowToUserProfile(row);
  });

  const updateProfile = Effect.fn("UserProfileStore.updateProfile")(function* (
    input: UpdateUserProfileInput,
  ) {
    const current = rowToUserProfile(yield* readRow());
    const nextAvatar =
      input.avatar === undefined
        ? current.avatar
        : input.avatar === null
          ? DEFAULT_USER_AVATAR_PRESET
          : input.avatar.trim();

    if (!isValidUserAvatarValue(nextAvatar)) {
      return yield* new UserProfileError({
        message: "Invalid user avatar value. Expected a preset ID or supported image data URL.",
      });
    }

    const now = yield* DateTime.now;
    const next: UserProfile = {
      displayName: input.displayName !== undefined ? input.displayName.trim() : current.displayName,
      handle: input.handle !== undefined ? input.handle.trim() : current.handle,
      bio: input.bio !== undefined ? input.bio : current.bio,
      avatar: nextAvatar,
      preferences: {
        language:
          input.preferences?.language !== undefined
            ? input.preferences.language.trim()
            : current.preferences.language,
        replyStyle: input.preferences?.replyStyle ?? current.preferences.replyStyle,
        workingHours:
          input.preferences?.workingHours !== undefined
            ? input.preferences.workingHours.trim()
            : current.preferences.workingHours,
      },
      updatedAt: DateTime.formatIso(now),
    };

    yield* sql`
      INSERT INTO exodus_user_profile (
        owner,
        display_name,
        handle,
        bio,
        avatar,
        preferred_language,
        reply_style,
        working_hours,
        updated_at
      ) VALUES (
        'user',
        ${next.displayName},
        ${next.handle},
        ${next.bio},
        ${next.avatar},
        ${next.preferences.language},
        ${next.preferences.replyStyle},
        ${next.preferences.workingHours},
        ${next.updatedAt}
      )
      ON CONFLICT(owner) DO UPDATE SET
        display_name = excluded.display_name,
        handle = excluded.handle,
        bio = excluded.bio,
        avatar = excluded.avatar,
        preferred_language = excluded.preferred_language,
        reply_style = excluded.reply_style,
        working_hours = excluded.working_hours,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError(
        (cause) =>
          new UserProfileError({
            message: "Failed to save user profile.",
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      ),
    );

    return next;
  });

  return UserProfileStore.of({ getProfile, updateProfile });
});

export const layer = Layer.effect(UserProfileStore, make);
