import {
  DEFAULT_USER_AVATAR_PRESET,
  DEFAULT_USER_PROFILE,
  formatUserAvatarPreset,
} from "@exodus/contracts/host";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe } from "vite-plus/test";

import * as SqlitePersistence from "../../../src/platform/sqlite/Sqlite.ts";
import { layerSqliteMigrator } from "../../../src/composition/startup/migrations/Migrations.ts";
import * as UserProfileStore from "../../../src/host/profile/UserProfileStore.ts";

const layer = UserProfileStore.layer.pipe(
  Layer.provideMerge(SqlitePersistence.layerMemory.pipe(Layer.provide(layerSqliteMigrator))),
);

describe("UserProfileStore", () => {
  it.layer(layer)("reads default profile and persists independent profile updates", (it) => {
    it.effect("returns default user profile before any write", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        const profile = yield* store.getProfile();
        assert.deepStrictEqual(profile, DEFAULT_USER_PROFILE);
      }),
    );

    it.effect("saves displayName, handle, bio, preset avatar, and communication preferences", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        const updated = yield* store.updateProfile({
          displayName: "  阿黄  ",
          handle: "  @jamie  ",
          bio: "Building Exodus",
          avatar: formatUserAvatarPreset("marble-4"),
          preferences: {
            language: "zh-CN",
            replyStyle: "concise",
            workingHours: "09:00-18:00",
          },
        });

        assert.equal(updated.displayName, "阿黄");
        assert.equal(updated.handle, "@jamie");
        assert.equal(updated.bio, "Building Exodus");
        assert.equal(updated.avatar, "preset:marble-4");
        assert.deepStrictEqual(updated.preferences, {
          language: "zh-CN",
          replyStyle: "concise",
          workingHours: "09:00-18:00",
        });
        assert.isNotNull(updated.updatedAt);

        const readBack = yield* store.getProfile();
        assert.deepStrictEqual(readBack, updated);
      }),
    );

    it.effect("accepts uploaded image data URLs and resets to default preset on null", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
        const withUpload = yield* store.updateProfile({ avatar: dataUrl });
        assert.equal(withUpload.avatar, dataUrl);

        const reset = yield* store.updateProfile({ avatar: null });
        assert.equal(reset.avatar, DEFAULT_USER_AVATAR_PRESET);
      }),
    );

    it.effect("atomically preserves concurrent patches to different profile fields", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        yield* Effect.all(
          [
            store.updateProfile({ displayName: "Concurrent name" }),
            store.updateProfile({ avatar: formatUserAvatarPreset("marble-6") }),
            store.updateProfile({ preferences: { language: "en-US" } }),
            store.updateProfile({ preferences: { workingHours: "10:00-19:00" } }),
          ],
          { concurrency: "unbounded" },
        );
        const profile = yield* store.getProfile();
        assert.equal(profile.displayName, "Concurrent name");
        assert.equal(profile.avatar, "preset:marble-6");
        assert.equal(profile.preferences.language, "en-US");
        assert.equal(profile.preferences.workingHours, "10:00-19:00");
        assert.equal(profile.bio, "Building Exodus");
        assert.equal(profile.preferences.replyStyle, "concise");
      }),
    );

    it.effect("rejects an invalid patch without partially modifying other fields", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        const before = yield* store.getProfile();
        yield* Effect.exit(
          store.updateProfile({
            displayName: "Must not save",
            avatar: "https://invalid.test/image",
          }),
        );
        assert.deepStrictEqual(yield* store.getProfile(), before);
      }),
    );

    it.effect("rejects invalid avatar URLs", () =>
      Effect.gen(function* () {
        const store = yield* UserProfileStore.UserProfileStore;
        const result = yield* Effect.exit(
          store.updateProfile({ avatar: "https://example.com/avatar.png" }),
        );
        assert.equal(result._tag, "Failure");
      }),
    );
  });
});
