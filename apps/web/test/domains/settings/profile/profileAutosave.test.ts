import { DEFAULT_USER_PROFILE, UserProfileError, type UserProfile } from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Exit from "effect/Exit";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  createProfileAutosaveRegistry,
  type ProfileSaveOutcome,
} from "~/domains/settings/connected/profileAutosave";
import type { UserProfilePatch } from "~/domains/settings/settingsTypes";

const initial: UserProfile = { ...DEFAULT_USER_PROFILE, displayName: "Ada" };
const env = EnvironmentId.make("profile-registry-recovery");

describe("profile draft lifetime", () => {
  it("projects every in-flight character and keeps the newer patch during both acknowledgements", async () => {
    const registry = createProfileAutosaveRegistry();
    registry.setAcknowledged(env, initial);
    const first = Promise.withResolvers<ProfileSaveOutcome>();
    const second = Promise.withResolvers<ProfileSaveOutcome>();
    const save = vi
      .fn<(patch: UserProfilePatch) => Promise<ProfileSaveOutcome>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const type = (suffix: string) =>
      registry.enqueuePatch({
        environmentId: env,
        save,
        patch: { displayName: registry.getSnapshot(env).profile.displayName + suffix },
      });
    type("X");
    expect(registry.getSnapshot(env).profile.displayName).toBe("AdaX");
    type("Y");
    expect(registry.getSnapshot(env).profile.displayName).toBe("AdaXY");
    first.resolve({ ok: true, profile: { ...initial, displayName: "AdaX" } });
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(registry.getSnapshot(env).profile.displayName).toBe("AdaXY");
    second.resolve({ ok: true, profile: { ...initial, displayName: "AdaXY" } });
    await vi.waitFor(() => expect(registry.getSnapshot(env).status).toBe("saved"));
    expect(registry.getSnapshot(env).profile.displayName).toBe("AdaXY");
  });

  it("retains failed and newer fields without an automatic retry loop, then retries the complete draft", async () => {
    const registry = createProfileAutosaveRegistry();
    registry.setAcknowledged(env, initial);
    const first = Promise.withResolvers<ProfileSaveOutcome>();
    const save = vi
      .fn<(patch: UserProfilePatch) => Promise<ProfileSaveOutcome>>()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValue({
        ok: true,
        profile: { ...initial, displayName: "阿黄", avatar: "preset:marble-4" },
      });
    registry.enqueuePatch({
      environmentId: env,
      save,
      patch: { displayName: "draft", avatarUrl: "preset:marble-4" },
    });
    registry.enqueuePatch({ environmentId: env, save, patch: { displayName: "阿黄" } });
    first.resolve({ ok: false, error: "offline" });
    await vi.waitFor(() => expect(registry.getSnapshot(env).status).toBe("error"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(registry.getSnapshot(env).profile).toMatchObject({
      displayName: "阿黄",
      avatar: "preset:marble-4",
    });
    registry.enqueuePatch({ environmentId: env, save, patch: {} });
    await vi.waitFor(() => expect(registry.getSnapshot(env).status).toBe("saved"));
    expect(save).toHaveBeenLastCalledWith({ displayName: "阿黄", avatarUrl: "preset:marble-4" });
  });

  it("converts thrown save failures into recoverable drafts", async () => {
    const registry = createProfileAutosaveRegistry();
    registry.setAcknowledged(env, initial);
    registry.enqueuePatch({
      environmentId: env,
      patch: { bio: "retained" },
      save: async () => {
        throw new Error("transport lost");
      },
    });
    await vi.waitFor(() => expect(registry.getSnapshot(env).error).toBe("transport lost"));
    expect(registry.getSnapshot(env).profile.bio).toBe("retained");
  });

  it("ignores a stale load after an external acknowledgement and preserves another environment", async () => {
    const registry = createProfileAutosaveRegistry();
    const read = Promise.withResolvers<Exit.Exit<UserProfile, never>>();
    registry.attach(
      env,
      () => {},
      () => read.promise,
    );
    registry.setAcknowledged(env, { ...initial, displayName: "Latest" });
    const other = EnvironmentId.make("profile-other-host");
    registry.setAcknowledged(other, { ...initial, displayName: "Other" });
    read.resolve(Exit.succeed(initial));
    await read.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(registry.getSnapshot(env).profile.displayName).toBe("Latest");
    expect(registry.getSnapshot(other).profile.displayName).toBe("Other");
  });

  it("distinguishes unreadable from absent data and waits for a successful read before writing a draft", async () => {
    const registry = createProfileAutosaveRegistry();
    const read = vi
      .fn()
      .mockResolvedValueOnce(Exit.fail(new UserProfileError({ message: "read denied" })))
      .mockResolvedValueOnce(Exit.succeed(initial));
    registry.attach(env, () => {}, read);
    await vi.waitFor(() => expect(registry.getSnapshot(env).loadError).toBe("read denied"));
    expect(registry.getSnapshot(env).loaded).toBe(false);
    const save = vi.fn().mockResolvedValue({ ok: true, profile: { ...initial, bio: "notes" } });
    registry.enqueuePatch({ environmentId: env, patch: { bio: "notes" }, save });
    expect(save).not.toHaveBeenCalled();
    registry.retryLoad(env, read);
    await vi.waitFor(() => expect(registry.getSnapshot(env).status).toBe("saved"));
    expect(registry.getSnapshot(env).loadError).toBeUndefined();
    expect(save).toHaveBeenCalledExactlyOnceWith({ bio: "notes" });
  });
});
