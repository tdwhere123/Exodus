import { RegistryContext } from "@effect/atom-react";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { DEFAULT_USER_PROFILE, UserProfileError, type UserProfile } from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Exit from "effect/Exit";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../render";
import { ConnectedOnboardingFlow } from "~/domains/relations/onboarding/ConnectedOnboardingFlow";
import { OnboardingProfileStep } from "~/domains/relations/onboarding/OnboardingProfileStep";
import {
  createProfileAutosaveRegistry,
  type ProfileSaveOutcome,
} from "~/domains/settings/connected/profileAutosave";
import { UserProfileEditor } from "~/domains/settings/profile/UserProfileEditor";
import { serverEnvironment } from "~/environments/server";

const mocked = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  usePrimaryEnvironmentId: () => null,
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDomainProjection: () => ({
    status: "ready",
    state: emptyDomainProjectionState,
    error: null,
  }),
  useExodusDispatchCommand: () => vi.fn(),
}));
vi.mock("~/domains/settings/connected/useProviderAuthController", async (original) => ({
  ...(await original<typeof import("~/domains/settings/connected/useProviderAuthController")>()),
  useProviderAuthController: () => ({
    providerDirectory: [],
    providerAuth: undefined,
    refreshing: false,
    refreshError: null,
  }),
}));
vi.mock("~/environments/server", async (original) => {
  const actual = await original<typeof import("~/environments/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configProjection: () => config,
      providersValueAtom: () => providers,
    },
  };
});
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: unknown) =>
    command === serverEnvironment.getUserProfile ? mocked.read : mocked.save,
}));
const config = Atom.make(AsyncResult.success({ providers: [], source: "live" }));
const providers = Atom.make([]);
const initial: UserProfile = { ...DEFAULT_USER_PROFILE, displayName: "Ada" };
const env = EnvironmentId.make("profile-controlled-input");

function en(node: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>
  );
}

describe("profile integrity in the production editor and onboarding entry", () => {
  it("keeps a controlled input stable through delayed saves and Chinese composition", async () => {
    const registry = createProfileAutosaveRegistry();
    registry.setAcknowledged(env, initial);
    const writes: Array<ReturnType<typeof Promise.withResolvers<ProfileSaveOutcome>>> = [];
    function Editor() {
      const [snap, setSnap] = useState(() => registry.getSnapshot(env));
      useEffect(() => registry.attach(env, setSnap, async () => Exit.succeed(initial)), []);
      return (
        <UserProfileEditor
          mode="account"
          value={{ ...snap.profile, avatarUrl: snap.profile.avatar }}
          onChange={(patch) =>
            registry.enqueuePatch({
              environmentId: env,
              patch,
              save: () => {
                const write = Promise.withResolvers<ProfileSaveOutcome>();
                writes.push(write);
                return write.promise;
              },
            })
          }
        />
      );
    }
    await using screen = await render(en(<Editor />), { router: false });
    const input = screen.getByRole("textbox", { name: "Display name" });
    await input.fill("AdaX");
    await expect.element(input).toHaveValue("AdaX");
    await input.fill("AdaXY");
    await act(() => writes[0]!.resolve({ ok: true, profile: { ...initial, displayName: "AdaX" } }));
    await expect.element(input).toHaveValue("AdaXY");
    expect(writes).toHaveLength(2);
    const element = input.element() as HTMLInputElement;
    await act(() => {
      element.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(element, "阿");
      element.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: "阿", isComposing: true }),
      );
      set.call(element, "阿黄");
      element.dispatchEvent(
        new InputEvent("input", { bubbles: true, data: "黄", isComposing: true }),
      );
      element.dispatchEvent(
        new CompositionEvent("compositionend", { bubbles: true, data: "阿黄" }),
      );
    });
    await expect.element(input).toHaveValue("阿黄");
    await act(() =>
      writes[1]!.resolve({ ok: true, profile: { ...initial, displayName: "AdaXY" } }),
    );
    await expect.element(input).toHaveValue("阿黄");
    await act(() => writes[2]!.resolve({ ok: false, error: "offline" }));
    await expect.element(input).toHaveValue("阿黄");
    expect(registry.getSnapshot(env).status).toBe("error");
  });

  it("keeps the connected onboarding step after a real command failure, retries, and returns without losing the draft", async () => {
    const host = EnvironmentId.make("profile-connected-onboarding");
    const read = Promise.withResolvers<Exit.Exit<UserProfile, never>>();
    mocked.read.mockReturnValue(read.promise);
    mocked.save
      .mockReset()
      .mockResolvedValueOnce(Exit.fail(new UserProfileError({ message: "Profile save failed" })))
      .mockResolvedValueOnce(
        Exit.succeed({ ...initial, displayName: "New name", avatar: "preset:marble-8" }),
      );
    const atoms = AtomRegistry.make();
    await using screen = await render(
      en(
        <RegistryContext.Provider value={atoms}>
          <ConnectedOnboardingFlow environmentId={host} defaultStep="profile" />
        </RegistryContext.Provider>,
      ),
      { router: false },
    );
    await expect
      .element(screen.getByRole("button", { name: "Continue", exact: true }))
      .toBeDisabled();
    await act(() =>
      read.resolve(Exit.succeed({ ...DEFAULT_USER_PROFILE, avatar: "preset:marble-8" })),
    );
    await screen.getByRole("textbox", { name: "Display name" }).fill("New name");
    await screen.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(screen.getByRole("alert")).toHaveTextContent("Profile save failed");
    await expect.element(screen.getByRole("heading", { name: "Your profile" })).toBeVisible();
    await expect
      .element(screen.getByRole("textbox", { name: "Display name" }))
      .toHaveValue("New name");
    await screen.getByRole("button", { name: "Continue", exact: true }).click();
    await expect.element(screen.getByRole("heading", { name: "Connect a model" })).toBeVisible();
    expect(mocked.save).toHaveBeenLastCalledWith({
      environmentId: host,
      input: { displayName: "New name" },
    });
    await screen.getByRole("button", { name: "Back", exact: true }).click();
    await expect
      .element(screen.getByRole("textbox", { name: "Display name" }))
      .toHaveValue("New name");
    expect(
      screen.container.querySelector('[data-preset-id="marble-8"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    atoms.dispose();
  });

  it("hydrates only untouched profile fields when host data arrives after editing", async () => {
    const save = vi.fn();
    const props = {
      locale: "en" as const,
      userProfileLoaded: true,
      onAdvance: vi.fn(),
      onTouched: vi.fn(),
      onSaveProfile: save,
    };
    await using screen = await render(en(<OnboardingProfileStep {...props} />), { router: false });
    await screen.getByRole("textbox", { name: "Display name" }).fill("Local draft");
    await screen.rerender(
      en(
        <OnboardingProfileStep
          {...props}
          userProfile={{ ...initial, avatar: "preset:marble-7" }}
        />,
      ),
    );
    await expect
      .element(screen.getByRole("textbox", { name: "Display name" }))
      .toHaveValue("Local draft");
    expect(
      screen.container.querySelector('[data-preset-id="marble-7"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    await screen.getByRole("button", { name: "Continue", exact: true }).click();
    expect(save).toHaveBeenCalledExactlyOnceWith({ displayName: "Local draft" });
  });
});
