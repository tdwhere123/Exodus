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

export class UserProfileStore extends Context.Service<UserProfileStore, UserProfileStoreShape>()(
  "@exodus/server/host/profile/UserProfileStore",
) {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const readRow = Effect.fn("UserProfileStore.readRow")(function* () {
    // One statement applies only submitted fields; concurrent patches cannot restore stale values.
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
    const defaults = DEFAULT_USER_PROFILE;
    const nextAvatar =
      input.avatar === undefined
        ? defaults.avatar
        : input.avatar === null
          ? DEFAULT_USER_AVATAR_PRESET
          : input.avatar.trim();

    if (!isValidUserAvatarValue(nextAvatar)) {
      return yield* new UserProfileError({
        message: "Invalid user avatar value. Expected a preset ID or supported image data URL.",
      });
    }

    const now = yield* DateTime.now;
    const insert: UserProfile = {
      displayName:
        input.displayName !== undefined ? input.displayName.trim() : defaults.displayName,
      handle: input.handle !== undefined ? input.handle.trim() : defaults.handle,
      bio: input.bio !== undefined ? input.bio : defaults.bio,
      avatar: nextAvatar,
      preferences: {
        language:
          input.preferences?.language !== undefined
            ? input.preferences.language.trim()
            : defaults.preferences.language,
        replyStyle: input.preferences?.replyStyle ?? defaults.preferences.replyStyle,
        workingHours:
          input.preferences?.workingHours !== undefined
            ? input.preferences.workingHours.trim()
            : defaults.preferences.workingHours,
      },
      updatedAt: DateTime.formatIso(now),
    };

    // One statement applies only submitted fields; concurrent patches cannot restore stale values.
    const rows = yield* sql<UserProfileRow>`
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
        ${insert.displayName},
        ${insert.handle},
        ${insert.bio},
        ${insert.avatar},
        ${insert.preferences.language},
        ${insert.preferences.replyStyle},
        ${insert.preferences.workingHours},
        ${insert.updatedAt}
      )
      ON CONFLICT(owner) DO UPDATE SET
        display_name = CASE WHEN ${input.displayName !== undefined ? 1 : 0} THEN excluded.display_name ELSE exodus_user_profile.display_name END,
        handle = CASE WHEN ${input.handle !== undefined ? 1 : 0} THEN excluded.handle ELSE exodus_user_profile.handle END,
        bio = CASE WHEN ${input.bio !== undefined ? 1 : 0} THEN excluded.bio ELSE exodus_user_profile.bio END,
        avatar = CASE WHEN ${input.avatar !== undefined ? 1 : 0} THEN excluded.avatar ELSE exodus_user_profile.avatar END,
        preferred_language = CASE WHEN ${input.preferences?.language !== undefined ? 1 : 0} THEN excluded.preferred_language ELSE exodus_user_profile.preferred_language END,
        reply_style = CASE WHEN ${input.preferences?.replyStyle !== undefined ? 1 : 0} THEN excluded.reply_style ELSE exodus_user_profile.reply_style END,
        working_hours = CASE WHEN ${input.preferences?.workingHours !== undefined ? 1 : 0} THEN excluded.working_hours ELSE exodus_user_profile.working_hours END,
        updated_at = excluded.updated_at
      RETURNING display_name, handle, bio, avatar, preferred_language, reply_style, working_hours, updated_at
    `.pipe(
      Effect.mapError(
        (cause) =>
          new UserProfileError({
            message: "Failed to save user profile.",
            detail: cause instanceof Error ? cause.message : String(cause),
          }),
      ),
    );

    return rowToUserProfile(rows[0]);
  });

  return UserProfileStore.of({ getProfile, updateProfile });
});

export const layer = Layer.effect(UserProfileStore, make);
