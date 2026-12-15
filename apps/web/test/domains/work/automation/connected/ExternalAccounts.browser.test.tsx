import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  type ExternalAccountPublic,
  type ExternalAccountListResponse,
} from "@exodus/contracts/observation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import {
  EntityVersion,
  EnvironmentId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  AccountRow,
  ExternalAccountsSettingsGate,
} from "~/domains/work/automation/sources/ExternalAccountsPanel";
import {
  listExternalAccounts,
  beginExternalAccountAuthorization,
  createExternalAccount,
} from "~/domains/environment/observation/observationQueries";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { act, render } from "../../../../render";

type ListResult =
  | {
      readonly _tag: "Success";
      readonly value: typeof ExternalAccountListResponse.Type;
    }
  | { readonly _tag: "Failure" };

const controls = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  listeners: new Set<() => void>(),
  create: vi.fn(),
  begin: vi.fn(),
  popup: vi.fn(),
  list: vi.fn<
    (
      input: { readonly environmentId: EnvironmentId },
      call: { readonly signal: AbortSignal },
    ) => Promise<ListResult>
  >(),
}));

vi.mock("~/host/identity/googleAuthorizationPopup", () => ({
  reserveGoogleSignInPopup: controls.popup,
}));

vi.mock("~/environments/environments", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    controls.listeners.add(listener);
    return () => {
      controls.listeners.delete(listener);
    };
  };
  const getSnapshot = () => controls.environmentId;
  return {
    ...(await importOriginal<typeof import("~/environments/environments")>()),
    usePrimaryEnvironmentId: () => useSyncExternalStore(subscribe, getSnapshot),
  };
});

vi.mock("~/rpc/atomHooks", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/rpc/atomHooks")>();
  return {
    ...original,
    useAtomCommand: (command: unknown, ...args: never[]) => {
      if (command === listExternalAccounts) return controls.list;
      if (command === createExternalAccount) return controls.create;
      if (command === beginExternalAccountAuthorization) return controls.begin;
      return (original.useAtomCommand as (...args: unknown[]) => unknown)(command, ...args);
    },
  };
});

function setAccountHost(environmentId: EnvironmentId | null) {
  controls.environmentId = environmentId;
  for (const listener of controls.listeners) listener();
}

function mockAccountHost(environmentId: EnvironmentId) {
  setAccountHost(environmentId);
  return {
    [Symbol.dispose]: () => {
      setAccountHost(null);
      controls.list.mockReset();
      controls.create.mockReset();
      controls.begin.mockReset();
      controls.popup.mockReset();
    },
  };
}

const settings = () => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <AppAtomRegistryProvider>
      <ExternalAccountsSettingsGate />
    </AppAtomRegistryProvider>
  </GTProvider>
);

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("External accounts", () => {
  it("distinguishes per-subscription failures and recovery without hiding earlier gaps", async () => {
    const at = "2026-12-13T10:00:00.000Z";
    const account = {
      accountId: "gmail.example",
      connectorKind: "gmail",
      subject: "Inbox",
      scopes: [],
      credentialScopeKey: "synthetic",
      status: "active",
      createdAt: at,
      updatedAt: at,
      revokedAt: null,
      collections: [
        {
          subscriptionId: ObservationSubscriptionId.make("sub-main"),
          state: "recovered",
          lastSuccessAt: at,
          lastFailureAt: at,
          hasHistoryGap: true,
        },
        {
          subscriptionId: ObservationSubscriptionId.make("sub-other"),
          state: "auth_failed",
          lastSuccessAt: null,
          lastFailureAt: at,
          hasHistoryGap: false,
        },
      ],
    } satisfies ExternalAccountPublic;
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AccountRow
          account={account}
          subscriptions={[]}
          busy={false}
          onTest={vi.fn()}
          onRevoke={vi.fn()}
        />
      </GTProvider>,
    );
    await expect.element(page.getByText("Subscription 1 · Sync resumed")).toBeVisible();
    await expect.element(page.getByText("Subscription 2 · Authorization required")).toBeVisible();
    await expect
      .element(page.getByText("Some earlier activity could not be retrieved."))
      .toBeVisible();
    expect(
      [...document.querySelectorAll('[data-slot="external-collection-status"] time')].map((e) =>
        e.getAttribute("datetime"),
      ),
    ).toEqual([at]);
  });

  it("shows the connection prompt without account actions until a Host is selected", async () => {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ExternalAccountsSettingsGate />
      </GTProvider>,
    );
    const expectUnbound = async () => {
      await expect
        .element(screen.getByText("Connect to a workspace host to manage external accounts."))
        .toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: "Gmail", exact: true }))
        .not.toBeInTheDocument();
      await expect
        .element(screen.getByRole("button", { name: "Begin sign-in", exact: true }))
        .not.toBeInTheDocument();
      expect(controls.list).not.toHaveBeenCalled();
      expect(controls.create).not.toHaveBeenCalled();
      expect(controls.begin).not.toHaveBeenCalled();
      expect(controls.popup).not.toHaveBeenCalled();
    };
    await expectUnbound();
    await screen.rerender(settings());
    await expectUnbound();
  });

  it("offers the advanced OAuth fields for a selected Host but cannot sign in without a client", async () => {
    const environmentId = EnvironmentId.make("synthetic-gmail-unconfigured");
    using _host = mockAccountHost(environmentId);
    controls.list.mockResolvedValue({
      _tag: "Success",
      value: { gmailDesktop: { configured: false, waitingFor: null }, accounts: [] },
    });
    await using screen = await render(settings());
    await expect
      .element(screen.getByText("No external accounts yet.", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByText("This host has no Gmail client", { exact: false }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Gmail", exact: true }).click();
    await expect
      .element(screen.getByText("This host has no Gmail client", { exact: false }))
      .toBeVisible();
    const signIn = screen.getByRole("button", { name: "Connect Gmail", exact: true });
    const advanced = screen.getByRole("button", { name: "Configure Gmail", exact: true });
    await expect.element(signIn).not.toBeInTheDocument();
    await expect.element(advanced).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByLabelText("Client ID")).not.toBeInTheDocument();
    await expect.element(screen.getByLabelText("Redirect URI")).not.toBeInTheDocument();

    await advanced.click();
    await expect.element(screen.getByText("gmail.readonly", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("EXODUS_GMAIL_OAUTH_CLIENT_ID", { exact: false }))
      .toBeVisible();
    for (const label of ["Client ID", "Redirect URI", "Account label"]) {
      const field = screen.getByLabelText(label, { exact: true });
      await expect.element(field).toBeVisible();
      await expect.element(field).toHaveValue("");
    }
    await expect.element(signIn).toBeDisabled();
    await screen.getByLabelText("Client ID").fill("not-valid");
    await expect.element(signIn).toBeDisabled();
    await screen.getByLabelText("Client ID").fill("fixture.apps.googleusercontent.com");
    await expect.element(signIn).toBeEnabled();
    expect(controls.list).toHaveBeenCalledExactlyOnceWith(
      { environmentId, input: {} },
      { signal: expect.any(AbortSignal) },
    );
    expect(controls.create).not.toHaveBeenCalled();
    expect(controls.begin).not.toHaveBeenCalled();
    expect(controls.popup).not.toHaveBeenCalled();
  });

  it("hands Gmail to a reserved tab and waits for the host, not the popup, to confirm it", async () => {
    const host = EnvironmentId.make("synthetic-gmail-host");
    using _host = mockAccountHost(host);
    const openAuthorization = vi.fn(() => true);
    const discard = vi.fn();
    controls.popup.mockReturnValue({ openAuthorization, discard });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      response_type: "code",
      state: "current",
      code_challenge: "fixture",
      code_challenge_method: "S256",
      scope: GMAIL_READONLY_SCOPE,
      redirect_uri: "http://127.0.0.1:53010/callback",
    }).toString();
    let accountId = "";
    let connected = false;
    controls.create.mockImplementation(async ({ input }: { input: { accountId: string } }) => {
      accountId = input.accountId;
      return { _tag: "Success" };
    });
    controls.begin.mockResolvedValue({
      _tag: "Success",
      value: { authorizationUrl: url.href, state: "current" },
    });
    controls.list.mockImplementation(async () => ({
      _tag: "Success",
      value: {
        gmailDesktop: { configured: true, waitingFor: accountId && !connected ? accountId : null },
        accounts: !accountId
          ? []
          : [
              {
                accountId,
                connectorKind: GMAIL_CONNECTOR_KIND,
                subject: "My mail",
                scopes: [GMAIL_READONLY_SCOPE],
                credentialScopeKey: "synthetic",
                status: connected ? "active" : "pending",
                ...(connected ? { gmailGrantRevision: 3 } : {}),
                createdAt: "2026-12-13T10:00:00.000Z",
                updatedAt: "2026-12-13T10:00:00.000Z",
                revokedAt: null,
              },
            ],
      },
    }));
    await using screen = await render(settings());
    await screen.getByRole("button", { name: "Gmail", exact: true }).click();
    await expect
      .element(screen.getByText("Sign in on the host computer", { exact: false }))
      .toBeVisible();
    await expect.element(screen.getByLabelText("Client ID")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Connect Gmail" }).click();
    await expect.element(screen.getByText("Finish Google sign-in", { exact: false })).toBeVisible();
    expect(controls.create).toHaveBeenCalledOnce();
    expect(controls.begin).toHaveBeenCalledWith({
      environmentId: host,
      input: { accountId, callback: "gmail_desktop" },
    });
    expect(openAuthorization).toHaveBeenCalledWith(url.href);
    expect(discard).toHaveBeenCalledOnce();
    expect(document.body.textContent).not.toContain("Gmail is connected.");
    expect(document.body.textContent).not.toContain("accounts.google.com");
    await expect.element(screen.getByText("Windows-to-WSL", { exact: false })).toBeVisible();
    await screen.getByRole("button", { name: "Reopen Google sign-in" }).click();
    expect(openAuthorization).toHaveBeenCalledTimes(2);
    expect(controls.create).toHaveBeenCalledOnce();
    connected = true;
    await expect
      .element(screen.getByText("Gmail is connected.", { exact: false }), { timeout: 5000 })
      .toBeVisible();
    expect(controls.begin).toHaveBeenCalledOnce();
  });

  it("opens Calendar consent for its own pending registration without a manual code", async () => {
    const host = EnvironmentId.make("synthetic-calendar-host");
    using _host = mockAccountHost(host);
    const accountId = "calendar.pending";
    const scope = "https://www.googleapis.com/auth/calendar.readonly";
    const openAuthorization = vi.fn(() => true);
    controls.popup.mockReturnValue({ openAuthorization, discard: vi.fn() });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      response_type: "code",
      state: "current",
      code_challenge: "fixture",
      code_challenge_method: "S256",
      scope,
      redirect_uri: "http://127.0.0.1:53010/callback",
    }).toString();
    controls.begin.mockResolvedValue({
      _tag: "Success",
      value: { authorizationUrl: url.href, state: "current" },
    });
    let connected = false;
    controls.list.mockImplementation(async () => ({
      _tag: "Success",
      value: {
        gmailDesktop: { configured: false, waitingFor: null },
        calendarDesktop: {
          configured: true,
          waitingFor: controls.begin.mock.calls.length && !connected ? accountId : null,
        },
        accounts: [
          {
            accountId,
            connectorKind: "google-calendar",
            subject: "Personal calendar",
            scopes: [scope],
            credentialScopeKey: "synthetic",
            status: connected ? "active" : "pending",
            createdAt: "2026-12-13T10:00:00.000Z",
            updatedAt: "2026-12-13T10:00:00.000Z",
            revokedAt: null,
          },
        ],
      },
    }));
    await using screen = await render(settings());
    await screen.getByRole("button", { name: /Retry.*Google Calendar/ }).click();
    await expect
      .element(screen.getByText("Calendar will connect automatically", { exact: false }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Retry sign-in", exact: true }).click();
    await expect.element(screen.getByText("Finish Google sign-in", { exact: false })).toBeVisible();
    expect(controls.create).not.toHaveBeenCalled();
    expect(controls.begin).toHaveBeenCalledWith({
      environmentId: host,
      input: { accountId, callback: "calendar_desktop" },
    });
    expect(openAuthorization).toHaveBeenCalledWith(url.href);
    expect(document.body.textContent).not.toContain("Google Calendar is connected.");
    connected = true;
    await expect
      .element(screen.getByText("Google Calendar is connected.", { exact: false }), {
        timeout: 5000,
      })
      .toBeVisible();
    expect(controls.begin).toHaveBeenCalledOnce();
  });

  it("retries a declined callback on its pending registration without creating another mailbox", async () => {
    const host = EnvironmentId.make("synthetic-gmail-retry");
    using _host = mockAccountHost(host);
    const at = "2026-12-13T10:00:00.000Z";
    const accountId = "gmail.retry";
    controls.list.mockResolvedValue({
      _tag: "Success",
      value: {
        gmailDesktop: { configured: true, waitingFor: null },
        accounts: [
          {
            accountId,
            connectorKind: GMAIL_CONNECTOR_KIND,
            subject: "Test mail",
            status: "pending",
            scopes: [GMAIL_READONLY_SCOPE],
            credentialScopeKey: "synthetic",
            createdAt: at,
            updatedAt: at,
            revokedAt: null,
          },
        ],
      },
    });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      response_type: "code",
      state: "declined",
      scope: GMAIL_READONLY_SCOPE,
      code_challenge: "fixture",
      code_challenge_method: "S256",
      redirect_uri: "http://127.0.0.1:53010/callback",
    }).toString();
    controls.popup.mockReturnValue({ openAuthorization: () => true, discard: vi.fn() });
    controls.begin.mockResolvedValue({
      _tag: "Success",
      value: { authorizationUrl: url.href, state: "declined" },
    });
    await using screen = await render(settings());
    await screen.getByRole("button", { name: "Retry Gmail", exact: true }).click();
    const retry = screen.getByRole("button", { name: "Retry sign-in", exact: true });
    await retry.click();
    await expect
      .element(screen.getByText("without connecting Gmail", { exact: false }))
      .toBeVisible();
    await retry.click();
    expect(controls.begin).toHaveBeenCalledTimes(2);
    for (const [request] of controls.begin.mock.calls)
      expect(request).toEqual({
        environmentId: host,
        input: { accountId, callback: "gmail_desktop" },
      });
    expect(controls.create).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Gmail is connected.");
  });

  it("requires an explicit same-mailbox renewal and never creates a replacement account", async () => {
    const environmentId = EnvironmentId.make("synthetic-gmail-renewal");
    using _host = mockAccountHost(environmentId);
    const accountId = "gmail.original";
    const at = "2026-12-13T10:00:00.000Z";
    controls.list.mockResolvedValue({
      _tag: "Success",
      value: {
        gmailDesktop: { configured: true, waitingFor: null },
        accounts: [
          {
            accountId,
            connectorKind: GMAIL_CONNECTOR_KIND,
            subject: "My mail",
            status: "active",
            scopes: [GMAIL_READONLY_SCOPE],
            credentialScopeKey: "synthetic",
            createdAt: at,
            updatedAt: at,
            revokedAt: null,
            gmailGrantRevision: 8,
          },
        ],
      },
    });
    controls.popup.mockReturnValue({ openAuthorization: () => true, discard: vi.fn() });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      response_type: "code",
      state: "renew",
      code_challenge: "fixture",
      code_challenge_method: "S256",
      scope: GMAIL_READONLY_SCOPE,
      redirect_uri: "http://127.0.0.1:53010/callback",
    }).toString();
    controls.begin.mockResolvedValue({
      _tag: "Success",
      value: { authorizationUrl: url.href, state: "renew" },
    });
    await using screen = await render(settings());
    await screen.getByRole("button", { name: "Reauthorize Gmail", exact: true }).click();
    expect(controls.begin).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Confirm reauthorization", exact: true }).click();
    await expect
      .element(screen.getByText("Gmail authorization was not updated", { exact: false }))
      .toBeVisible();
    expect(controls.begin).toHaveBeenCalledWith({
      environmentId,
      input: { accountId, callback: "gmail_desktop" },
    });
    expect(controls.create).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Gmail authorization updated.");
  });

  it("only shows empty after a successful host read, keeping error and retry separate", async () => {
    const host = EnvironmentId.make("synthetic-list-host");
    using _host = mockAccountHost(host);
    const first = Promise.withResolvers<ListResult>();
    const retry = Promise.withResolvers<ListResult>();
    controls.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
    await using screen = await render(settings());

    const loading = screen.getByText("Loading…", { exact: true });
    const failure = screen.getByText("External accounts could not be loaded.", { exact: true });
    const empty = screen.getByText("No external accounts yet.", { exact: true });
    await expect.element(loading).toBeVisible();
    await expect.element(empty).not.toBeInTheDocument();
    expect(controls.list.mock.calls[0]?.[0].environmentId).toBe(host);

    await act(() => first.resolve({ _tag: "Failure" }));
    await expect.element(failure).toBeVisible();
    await expect.element(empty).not.toBeInTheDocument();
    await expect.element(loading).not.toBeInTheDocument();

    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.element(loading).toBeVisible();
    await expect.element(failure).not.toBeInTheDocument();
    await expect.element(empty).not.toBeInTheDocument();
    expect(controls.list.mock.calls[1]?.[0].environmentId).toBe(host);

    await act(() => retry.resolve({ _tag: "Success", value: { accounts: [] } }));
    await expect.element(empty).toBeVisible();
    await expect.element(loading).not.toBeInTheDocument();
  });

  it("ignores a late account response from the previous host", async () => {
    const hostA = EnvironmentId.make("synthetic-list-a");
    const hostB = EnvironmentId.make("synthetic-list-b");
    using _host = mockAccountHost(hostA);
    const first = Promise.withResolvers<ListResult>();
    const second = Promise.withResolvers<ListResult>();
    controls.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await using screen = await render(settings());
    await vi.waitFor(() => expect(controls.list).toHaveBeenCalledTimes(1));
    const oldSignal = controls.list.mock.calls[0]?.[1].signal;

    await act(() => setAccountHost(hostB));
    await vi.waitFor(() => expect(controls.list).toHaveBeenCalledTimes(2));
    expect(oldSignal?.aborted).toBe(true);
    expect(controls.list.mock.calls[1]?.[0].environmentId).toBe(hostB);
    await act(() => second.resolve({ _tag: "Success", value: { accounts: [] } }));
    const empty = screen.getByText("No external accounts yet.", { exact: true });
    await expect.element(empty).toBeVisible();

    await act(() => first.resolve({ _tag: "Failure" }));
    await expect.element(empty).toBeVisible();
    expect(screen.getByText("External accounts could not be loaded.").query()).toBeNull();
  });

  it("shows a revoked credential as blocking collection without changing the subscription", async () => {
    const onTest = vi.fn();
    const onRevoke = vi.fn();
    const account = {
      accountId: "google-calendar.abc",
      connectorKind: "google-calendar",
      subject: "Ada",
      scopes: ["https://www.googleapis.com/auth/calendar.readonly"],
      credentialScopeKey: "scope-calendar",
      status: "revoked",
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
      revokedAt: "2026-11-30T10:00:00.000Z",
    } as ExternalAccountPublic;
    const subscription = {
      subscriptionId: ObservationSubscriptionId.make("sub-cal"),
      sourceKind: "external.calendar",
      targetKey: "primary",
      credentialScopeKey: "scope-calendar",
      filterDigest: "default",
      ownerKind: "user_private",
      ownerId: "user",
      projectId: null,
      exclusiveBotId: null,
      schedule: null,
      nextDueAt: null,
      status: "active",
      version: EntityVersion.make(1),
      createdAt: "2026-11-30T10:00:00.000Z",
      updatedAt: "2026-11-30T10:00:00.000Z",
    } as ObservationSubscription;

    const view = (current: ExternalAccountPublic) => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <AccountRow
          account={current}
          subscriptions={[subscription]}
          busy={false}
          onTest={onTest}
          onRevoke={onRevoke}
        />
      </GTProvider>
    );
    const test = page.getByRole("button", { name: "Test connection", exact: true });
    const disconnect = page.getByRole("button", { name: "Disconnect", exact: true });
    const blocked = page.getByText("Collection cannot continue", { exact: false });
    await using screen = await render(view({ ...account, status: "active", revokedAt: null }));
    await expect.element(blocked).not.toBeInTheDocument();
    await expect.element(disconnect).toBeEnabled();
    await test.click();
    expect(onTest).toHaveBeenCalledOnce();

    await screen.rerender(view(account));
    await expect.element(blocked).toBeVisible();
    await expect.element(page.getByText("primary", { exact: false })).toBeVisible();
    await expect.element(disconnect).toBeDisabled();
    await expect.element(test).not.toBeInTheDocument();
    expect(subscription.status).toBe("active");
    expect(onTest).toHaveBeenCalledOnce();
    expect(onRevoke).not.toHaveBeenCalled();
  });
});
