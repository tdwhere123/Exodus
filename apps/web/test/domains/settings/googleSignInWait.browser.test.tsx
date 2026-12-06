import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  type GoogleProfile,
} from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { getAppearanceRuntimeSnapshot } from "~/appearance/themeRuntime";
import { useSettingsPreferences } from "~/domains/settings/connected/useSettingsPreferences";
import { act, fakeTimers, render } from "../../render";

const profile = vi.hoisted(() => ({
  current: {
    configured: true,
    signedIn: false,
    clientIdConfigured: true,
  } as GoogleProfile,
  failReads: 0,
  openExternal: vi.fn(),
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label: string }) => {
    if (command.label.includes("start-google-sign-in")) {
      return async () => ({
        _tag: "Success" as const,
        value: {
          authUrl: "https://accounts.example/o/oauth",
          sessionId: "session",
          redirectUri: "http://127.0.0.1/callback",
        },
      });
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

vi.mock("~/state/settings/clientSettings", () => ({
  updateClientSettings: async () => {},
  useUpdateEnvironmentSettings: () => () => {},
}));

vi.mock("~/host/localApi", () => ({
  readLocalApi: () => ({ shell: { openExternal: profile.openExternal } }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function GoogleWaitProbe({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const prefs = useSettingsPreferences({
    resolvedEnvId: environmentId,
    clientSettings: DEFAULT_CLIENT_SETTINGS,
    environmentSettings: DEFAULT_SERVER_SETTINGS,
    serverProviders: [],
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
      <button type="button" onClick={prefs.handleSignInGoogle}>
        Start Google sign-in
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
