import { DEFAULT_CLIENT_SETTINGS, type GoogleProfile } from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import {
  getAppearanceRuntimeSnapshot,
  loadPersistedExodusThemeState,
  REDUCED_MOTION_STORAGE_KEY,
  restorePersistedExodusAppearance,
} from "~/appearance/themeRuntime";
import { useSettingsPreferences } from "~/domains/settings/connected/controllers/useSettingsPreferences";
import { act, fakeTimers, render, stubGlobal } from "../../render";

const profile = vi.hoisted(() => ({
  current: {
    configured: true,
    signedIn: false,
    clientIdConfigured: true,
  } as GoogleProfile,
  failReads: 0,
  openExternal: vi.fn(),
  start: vi.fn(),
  persistPreference: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: { readonly label: string }) => {
    if (command.label.includes("start-google-sign-in")) {
      return async () => {
        const authUrl = (await profile.start()) ?? "https://accounts.example/o/oauth";
        return {
          _tag: "Success" as const,
          value: {
            authUrl,
            sessionId: "session",
            redirectUri: "http://127.0.0.1/callback",
          },
        };
      };
    }
    if (command.label.includes("sign-out-google")) {
      return async () => ({ _tag: "Success" as const, value: { signedIn: false as const } });
    }
    return async () => {
      if (profile.failReads > 0) {
        profile.failReads -= 1;
        return { _tag: "Failure" as const };
      }
      return { _tag: "Success" as const, value: profile.current };
    };
  },
}));

vi.mock("~/environments/settings/clientSettings", () => ({
  persistClientSettingsUpdate: profile.persistPreference,
  useUpdateEnvironmentSettings: () => () => {},
}));

vi.mock("~/host/localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal: profile.openExternal } }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function GoogleWaitProbe({
  environmentId,
  access = "editable",
}: {
  readonly environmentId: EnvironmentId;
  readonly access?: "disconnected" | "restricted" | "editable";
}) {
  const prefs = useSettingsPreferences({
    resolvedEnvId: environmentId,
    canEditGeneralHostSettings: false,
    googleHostAccess: access,
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    themeState: getAppearanceRuntimeSnapshot(),
    onUpdateProfile: () => {},
    markSaved: () => {},
    markError: () => {},
    setSaving: () => {},
  });
  return (
    <div>
      <output
        data-phase={prefs.googleSignInPhase}
        data-pending={prefs.googleSignInPending ? "yes" : "no"}
        data-signed={prefs.googleAccount.signedIn ? "yes" : "no"}
        data-email={prefs.googleAccount.email ?? ""}
        data-dialog={prefs.localGoogleDialogOpen ? "open" : "closed"}
      >
        {prefs.googleSignInNotice ?? ""}
      </output>
      <button
        type="button"
        disabled={!prefs.surfaceHandlers.onSignInGoogle}
        onClick={prefs.handleSignInGoogle}
      >
        Start Google sign-in
      </button>
      <button
        type="button"
        data-submit
        onClick={() =>
          void prefs
            .startHostGoogleOAuth({ clientId: "example.apps.googleusercontent.com" })
            .then((r) => {
              if (r.ok) prefs.setLocalGoogleDialogOpen(false);
            })
        }
      >
        Submit public ID
      </button>
    </div>
  );
}

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

async function startWaiting() {
  profile.failReads = 0;
  const environmentId = EnvironmentId.make("env-google-wait");
  const screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <GoogleWaitProbe environmentId={environmentId} />
    </GTProvider>,
    { router: false },
  );
  await flush();
  await act(() => {
    screen.container.querySelector("button")?.click();
  });
  await flush();
  return screen;
}

it("keeps the Google wait through one failed profile read until sign-in completes", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  profile.failReads = 0;
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = () => screen.container.querySelector("output");
  profile.failReads = 1;
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(output()?.getAttribute("data-phase")).toBe("waiting");
  expect(output()?.getAttribute("data-pending")).toBe("yes");
  expect(output()?.getAttribute("data-signed")).toBe("no");
  expect(output()?.textContent).toContain("Could not check Google sign-in. Try again.");
  expect(output()?.textContent ?? "").not.toContain("timed out");
  expect(output()?.getAttribute("data-dialog")).toBe("closed");

  profile.current = {
    configured: true,
    signedIn: true,
    clientIdConfigured: true,
    email: "ada@example.com",
  };
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(output()?.getAttribute("data-phase")).toBe("idle");
  expect(output()?.getAttribute("data-pending")).toBe("no");
  expect(output()?.getAttribute("data-signed")).toBe("yes");
  expect(output()?.getAttribute("data-email")).toBe("ada@example.com");
  expect(output()?.getAttribute("data-dialog")).toBe("closed");
});

it("shows the Google sign-in timeout when profile reads keep failing", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  profile.failReads = 0;
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  profile.failReads = 200;
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  const output = screen.container.querySelector("output");
  expect(output?.getAttribute("data-phase")).toBe("cancelled");
  expect(output?.getAttribute("data-pending")).toBe("no");
  expect(output?.getAttribute("data-signed")).toBe("no");
  expect(output?.textContent).toContain("Google sign-in timed out. You can try again.");
  expect(output?.getAttribute("data-dialog")).toBe("closed");
});

it("keeps the Google wait through an unsigned profile read until sign-in completes", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = () => screen.container.querySelector("output");
  expect(output()?.getAttribute("data-phase")).toBe("waiting");
  expect(output()?.getAttribute("data-pending")).toBe("yes");
  expect(output()?.getAttribute("data-dialog")).toBe("closed");
  expect(output()?.textContent ?? "").not.toContain("Desktop Client ID");

  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(output()?.getAttribute("data-phase")).toBe("waiting");
  expect(output()?.getAttribute("data-pending")).toBe("yes");
  expect(output()?.textContent ?? "").not.toContain("timed out");

  profile.current = {
    configured: true,
    signedIn: true,
    clientIdConfigured: true,
    email: "ada@example.com",
  };
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(output()?.getAttribute("data-phase")).toBe("idle");
  expect(output()?.getAttribute("data-pending")).toBe("no");
  expect(output()?.getAttribute("data-dialog")).toBe("closed");
});

it("shows the Google sign-in timeout after the wait is left unsigned", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  await act(() => vi.advanceTimersByTimeAsync(180_000));
  const output = screen.container.querySelector("output");
  expect(output?.getAttribute("data-phase")).toBe("cancelled");
  expect(output?.getAttribute("data-pending")).toBe("no");
  expect(output?.textContent).toContain("Google sign-in timed out. You can try again.");
  expect(output?.getAttribute("data-dialog")).toBe("closed");
  expect(output?.textContent ?? "").not.toContain("Desktop Client ID");
});

it("exits waiting when the desktop cannot open Google authorization and lets the user retry", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  profile.openExternal.mockReset();
  profile.openExternal
    .mockRejectedValueOnce(new Error("Unable to open link."))
    .mockResolvedValueOnce(undefined);
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = () => screen.container.querySelector("output");
  try {
    expect(output()?.getAttribute("data-phase")).toBe("error");
    expect(output()?.getAttribute("data-pending")).toBe("no");
    expect(output()?.textContent).toContain("Could not start Google sign-in.");
    expect(output()?.getAttribute("data-dialog")).toBe("closed");

    await act(() => screen.container.querySelector("button")?.click());
    await flush();
    expect(output()?.getAttribute("data-phase")).toBe("waiting");
    expect(output()?.getAttribute("data-pending")).toBe("yes");
    expect(profile.openExternal).toHaveBeenCalledTimes(2);
  } finally {
    profile.openExternal.mockReset();
  }
});

it("offers retry without starting OAuth or polling when the web browser blocks the tab", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  profile.start.mockClear();
  const open = vi.fn(() => null);
  using _desktop = stubGlobal("desktopBridge", undefined);
  using _open = stubGlobal("open", open);
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = screen.container.querySelector("output");
  expect(open).toHaveBeenCalledExactlyOnceWith("", "_blank");
  expect(profile.start).not.toHaveBeenCalled();
  expect(output?.getAttribute("data-phase")).toBe("error");
  expect(output?.getAttribute("data-pending")).toBe("no");
  expect(output?.getAttribute("data-dialog")).toBe("closed");
  expect(output?.textContent).toContain("Allow pop-ups for Exodus");

  await act(() => vi.advanceTimersByTimeAsync(180_000));
  expect(output?.textContent).toContain("Allow pop-ups for Exodus");
  await act(() => screen.container.querySelector("button")?.click());
  expect(open).toHaveBeenCalledTimes(2);
  expect(profile.start).not.toHaveBeenCalled();
});

it("reserves a web tab from the click and waits only after handing off to it", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  const anchor = { click: vi.fn(), remove: vi.fn() };
  const document = { createElement: () => anchor, body: { append: vi.fn() } };
  const tab = {
    closed: false,
    opener: {},
    location: { href: "about:blank" },
    document,
    close: vi.fn(),
  };
  const open = vi.fn(() => tab);
  let release!: (url: string) => void;
  const hostResult = new Promise<string>((resolve) => {
    release = resolve;
  });
  profile.start.mockReset().mockReturnValueOnce(hostResult);
  using _desktop = stubGlobal("desktopBridge", undefined);
  using _open = stubGlobal("open", open);
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = screen.container.querySelector("output");

  expect(open).toHaveBeenCalledOnce();
  expect(tab.opener).toBeNull();
  expect(anchor.click).not.toHaveBeenCalled();
  expect(output?.getAttribute("data-phase")).toBe("loading");
  expect(output?.getAttribute("data-pending")).toBe("no");

  await act(() => release("https://accounts.google.com/o/oauth2/v2/auth?state=synthetic"));
  await flush();
  expect(anchor.click).toHaveBeenCalledOnce();
  expect(tab.close).not.toHaveBeenCalled();
  expect(output?.getAttribute("data-phase")).toBe("waiting");
  expect(output?.getAttribute("data-pending")).toBe("yes");

  profile.current = { configured: true, signedIn: true, clientIdConfigured: true };
  await act(() => vi.advanceTimersByTimeAsync(1_500));
  expect(output?.getAttribute("data-phase")).toBe("idle");
  expect(output?.getAttribute("data-pending")).toBe("no");
});

it("does not show the preceding host's late preference failure after switching hosts", async () => {
  const completed = Promise.withResolvers<void>();
  profile.persistPreference.mockReset().mockReturnValue(completed.promise);
  const markSaved = vi.fn();
  const markError = vi.fn();
  const setSaving = vi.fn();
  function PreferencesProbe({ envId }: { readonly envId: EnvironmentId }) {
    const prefs = useSettingsPreferences({
      resolvedEnvId: envId,
      canEditGeneralHostSettings: false,
      googleHostAccess: "editable",
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      themeState: getAppearanceRuntimeSnapshot(),
      onUpdateProfile: () => {},
      markSaved,
      markError,
      setSaving,
    });
    return (
      <button type="button" onClick={() => prefs.updateClientPref({ wordWrap: false })}>
        Turn off wrapping
      </button>
    );
  }
  const view = (id: string) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <PreferencesProbe envId={EnvironmentId.make(id)} />
    </GTProvider>
  );
  await using screen = await render(view("first-local-host"), { router: false });
  await screen.getByRole("button", { name: "Turn off wrapping" }).click();
  await vi.waitFor(() => expect(profile.persistPreference).toHaveBeenCalledOnce());
  expect(setSaving).toHaveBeenCalledOnce();
  expect(markSaved).not.toHaveBeenCalled();
  await screen.rerender(view("second-local-host"));
  await act(async () => {
    completed.reject(new Error("first host's disk was full"));
    await Promise.resolve();
  });
  expect(markError).not.toHaveBeenCalled();
  expect(markSaved).not.toHaveBeenCalled();
});

it("does not report reduced motion saved when local storage fails and retries the same choice", async () => {
  const saved = vi.fn();
  const failed = vi.fn();
  function Probe() {
    const { surfaceHandlers } = useSettingsPreferences({
      resolvedEnvId: null,
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      themeState: getAppearanceRuntimeSnapshot(),
      onUpdateProfile: () => {},
      canEditGeneralHostSettings: false,
      googleHostAccess: "editable",
      setSaving: () => {},
      markSaved: saved,
      markError: failed,
    });
    return (
      <button type="button" onClick={() => surfaceHandlers.onToggleReducedMotion(true)}>
        Reduce motion
      </button>
    );
  }

  const previous = localStorage.getItem(REDUCED_MOTION_STORAGE_KEY);
  const setItem = Storage.prototype.setItem;
  const failWrite = vi.spyOn(Storage.prototype, "setItem");
  try {
    localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, "false");
    failWrite.mockImplementationOnce(function (this: Storage, key, value) {
      if (key === REDUCED_MOTION_STORAGE_KEY)
        throw new DOMException("Storage unavailable", "QuotaExceededError");
      return setItem.call(this, key, value);
    });
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <Probe />
      </GTProvider>,
      { router: false },
    );
    const toggle = screen.getByRole("button", { name: "Reduce motion" });
    await toggle.click();
    expect(failed).toHaveBeenCalledExactlyOnceWith("Could not save this setting on this device.");
    expect(saved).not.toHaveBeenCalled();
    expect(loadPersistedExodusThemeState().reducedMotion).toBe(false);
    expect(getAppearanceRuntimeSnapshot().reducedMotion).toBe(false);
    await toggle.click();
    expect(saved).toHaveBeenCalledTimes(1);
    expect(loadPersistedExodusThemeState().reducedMotion).toBe(true);
    expect(getAppearanceRuntimeSnapshot().reducedMotion).toBe(true);
  } finally {
    failWrite.mockRestore();
    if (previous !== null) localStorage.setItem(REDUCED_MOTION_STORAGE_KEY, previous);
    else localStorage.removeItem(REDUCED_MOTION_STORAGE_KEY);
    restorePersistedExodusAppearance();
  }
});

it("routes a missing desktop client to setup and waits after submitting the public ID", async () => {
  profile.current = { configured: false, signedIn: false, clientIdConfigured: false };
  profile.start.mockReset();
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = screen.container.querySelector("output");
  expect(output?.getAttribute("data-phase")).toBe("configure");
  expect(output?.getAttribute("data-dialog")).toBe("open");
  expect(profile.start).not.toHaveBeenCalled();
  await act(() =>
    screen.container.querySelector<HTMLButtonElement>("button[data-submit]")?.click(),
  );
  await flush();
  expect(profile.start).toHaveBeenCalledOnce();
  expect(output?.getAttribute("data-phase")).toBe("waiting");
  expect(output?.getAttribute("data-dialog")).toBe("closed");
  expect(output?.getAttribute("data-pending")).toBe("yes");
});

it("stops polling only for this sign-in's failure and permits a new attempt", async () => {
  profile.current = { configured: true, signedIn: false, clientIdConfigured: true };
  using _desktop = stubGlobal("desktopBridge", {});
  using _timers = fakeTimers();
  await using screen = await startWaiting();
  const output = screen.container.querySelector("output");
  profile.current = { ...profile.current, signInFailure: { sessionId: "old", reason: "exchange" } };
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(output?.getAttribute("data-pending")).toBe("yes");
  profile.current = {
    ...profile.current,
    signInFailure: { sessionId: "session", reason: "exchange" },
  };
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(output?.getAttribute("data-phase")).toBe("error");
  expect(output?.textContent).toContain("could not finish sign-in");
  expect(output?.getAttribute("data-pending")).toBe("no");
  await act(() => screen.container.querySelector("button")?.click());
  await flush();
  profile.current = {
    ...profile.current,
    signInFailure: { sessionId: "session", reason: "declined" },
  };
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(output?.getAttribute("data-phase")).toBe("cancelled");
});

it("distinguishes disconnection from insufficient permission without starting OAuth", async () => {
  profile.start.mockReset();
  const view = (access: "restricted" | "disconnected") => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <GoogleWaitProbe environmentId={EnvironmentId.make("offline-host")} access={access} />
    </GTProvider>
  );
  await using screen = await render(view("disconnected"), { router: false });
  const output = screen.container.querySelector("output");
  expect(output?.textContent).toContain("Connect to a workspace host");
  await screen.rerender(view("restricted"));
  expect(output?.textContent).toContain("settings write access");
  expect(screen.container.querySelector("button")?.disabled).toBe(true);
  expect(profile.start).not.toHaveBeenCalled();
});
