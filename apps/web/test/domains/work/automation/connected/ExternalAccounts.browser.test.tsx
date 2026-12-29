import {
  GMAIL_CONNECTOR_KIND,
  GMAIL_READONLY_SCOPE,
  type ExternalAccountPublic,
  type ExternalAccountListResponse,
} from "@exodus/contracts/observation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  EnvironmentId,
  ObservationSubscriptionId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import * as Option from "effect/Option";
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
  host: "127.0.0.1",
  listeners: new Set<() => void>(),
  create: vi.fn(),
  begin: vi.fn(),
  dispatch: vi.fn(),
  subscriptions: {} as Record<string, ObservationSubscription>,
  watermarks: {} as Record<string, number>,
  popup: vi.fn(),
  list: vi.fn<
    (
      input: { readonly environmentId: EnvironmentId },
      call: { readonly signal: AbortSignal },
    ) => Promise<ListResult>
  >(),
}));

vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  usePreparedConnection: () =>
    Option.some({
      target: {
        _tag: "PrimaryConnectionTarget",
        httpBaseUrl: "https://" + controls.host,
        wsBaseUrl: "wss://" + controls.host,
      },
    }),
}));

vi.mock("~/host/identity/googleAuthorizationPopup", () => ({
  reserveGoogleSignInPopup: controls.popup,
}));

vi.mock("~/domains/environment/observation/observationQueries", async (original) => ({
  ...(await original<typeof import("~/domains/environment/observation/observationQueries")>()),
  useObservationSourceCatalog: () => ({
    status: "ready",
    sources: [{ kind: "external.mail", fields: [] }],
  }),
}));
vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  useExodusDispatchCommand: () => controls.dispatch,
  useExodusObservationProjection: () => ({
    status: "ready",
    state: { subscriptions: controls.subscriptions, watermarks: controls.watermarks },
  }),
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
      controls.host = "127.0.0.1";
      controls.list.mockReset();
      controls.create.mockReset();
      controls.begin.mockReset();
      controls.dispatch.mockReset();
      controls.subscriptions = {};
      controls.watermarks = {};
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

  it("requires a manual redirect when the configured host is remote", async () => {
    using _host = mockAccountHost(EnvironmentId.make("synthetic-remote"));
    controls.host = "host.example.invalid";
    const at = "2026-12-13T10:00:00.000Z";
    controls.list.mockResolvedValue({
      _tag: "Success",
      value: {
        gmailDesktop: { configured: true, waitingFor: null },
        accounts: [
          {
            accountId: "gmail.remote",
            connectorKind: GMAIL_CONNECTOR_KIND,
            subject: "My mail",
            scopes: [GMAIL_READONLY_SCOPE],
            credentialScopeKey: "synthetic",
            status: "active",
            createdAt: at,
            updatedAt: at,
            revokedAt: null,
            gmailGrantRevision: 3,
          },
        ],
      },
    });
    await using screen = await render(settings());
    await expect.element(screen.getByText("Set up read-only Gmail access")).toBeVisible();
    await screen.getByRole("button", { name: "Gmail", exact: true }).click();
    await expect
      .element(screen.getByText("Automatic sign-in is unavailable", { exact: false }))
      .toBeVisible();
    await screen.getByRole("button", { name: "Configure Gmail" }).click();
    const connect = screen.getByRole("button", { name: "Connect Gmail" });
    await screen.getByLabelText("Client ID").fill("fixture.apps.googleusercontent.com");
    await expect.element(connect).toBeDisabled();
    await screen.getByLabelText("Redirect URI").fill("https://client.example.invalid/callback");
    await expect.element(connect).toBeEnabled();
    await screen.getByRole("button", { name: "Reauthorize Gmail", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Advanced settings" }))
      .toHaveAttribute("aria-expanded", "true");
    const renew = screen.getByRole("button", { name: "Confirm reauthorization" });
    await expect.element(renew).toBeDisabled();
    await screen.getByLabelText("Client ID").fill("fixture.apps.googleusercontent.com");
    await expect.element(renew).toBeDisabled();
    await screen.getByLabelText("Redirect URI").fill("https://client.example.invalid/callback");
    await expect.element(renew).toBeEnabled();
    expect(controls.popup).not.toHaveBeenCalled();
    expect(controls.create).not.toHaveBeenCalled();
    expect(controls.begin).not.toHaveBeenCalled();
  });

  it.each(["connect", "follow", "mismatch", "later grant", "unidentified grant"])(
    "waits for the host before applying the explicit INBOX choice (%s)",
    async (choice) => {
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
      const at = "2026-12-13T10:00:00.000Z";
      const account = (): ExternalAccountPublic => ({
        accountId,
        connectorKind: GMAIL_CONNECTOR_KIND,
        subject: "My mail",
        scopes: [GMAIL_READONLY_SCOPE],
        credentialScopeKey: connected && choice === "mismatch" ? "other" : "synthetic",
        status: connected ? "active" : "pending",
        ...(connected ? { gmailGrantRevision: choice === "later grant" ? 4 : 3 } : {}),
        createdAt: at,
        updatedAt: at,
        revokedAt: null,
      });
      controls.create.mockImplementation(async ({ input }: { input: { accountId: string } }) => {
        accountId = input.accountId;
        return { _tag: "Success", value: { account: account() } };
      });
      controls.dispatch
        .mockResolvedValueOnce({ _tag: "Success", value: {} })
        .mockImplementationOnce(
          async (_host, envelope: CommandEnvelope<"observation.subscription.create">) => ({
            _tag: "Success",
            value: {
              command: envelope.command,
              requestId: envelope.requestId,
              receiptId: "receipt-inbox",
              createdAt: at,
              outcome: {
                kind: "success",
                value: {
                  subscription: {
                    ...envelope.payload,
                    subscriptionId: "existing",
                    status: "paused",
                    version: 2,
                    schedule: null,
                    nextDueAt: null,
                    exclusiveBotId: null,
                    createdAt: at,
                    updatedAt: at,
                  },
                },
              },
            },
          }),
        );
      controls.begin.mockResolvedValue({
        _tag: "Success",
        value: {
          authorizationUrl: url.href,
          state: "current",
          ...(choice === "unidentified grant" ? {} : { expectedGmailGrantRevision: 3 }),
        },
      });
      controls.list.mockImplementation(async () => ({
        _tag: "Success",
        value: {
          gmailDesktop: {
            configured: true,
            waitingFor: accountId && !connected ? accountId : null,
          },
          accounts: accountId ? [account()] : [],
        },
      }));
      await using screen = await render(settings());
      await screen.getByRole("button", { name: "Gmail", exact: true }).click();
      await expect
        .element(screen.getByText("Sign in on the host computer", { exact: false }))
        .toBeVisible();
      await expect.element(screen.getByLabelText("Client ID")).not.toBeInTheDocument();
      const inbox = screen.getByRole("checkbox", { name: "Also follow INBOX privately" });
      await expect.element(inbox).not.toBeChecked();
      if (choice !== "connect") await inbox.click();
      await screen.getByRole("button", { name: "Connect Gmail" }).click();
      await expect
        .element(screen.getByText("Finish Google sign-in", { exact: false }))
        .toBeVisible();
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
      expect(controls.dispatch).not.toHaveBeenCalled();
      connected = true;
      if (choice === "mismatch" || choice === "later grant" || choice === "unidentified grant") {
        await screen.getByRole("button", { name: "Refresh", exact: true }).click();
        expect(controls.dispatch).not.toHaveBeenCalled();
        await expect
          .element(screen.getByText("Could not verify the Gmail account.", { exact: false }))
          .toBeVisible();
        await expect
          .element(screen.getByRole("button", { name: "Follow INBOX privately" }))
          .toBeVisible();
        return;
      }
      await expect
        .element(screen.getByText("Gmail is connected.", { exact: false }), { timeout: 5000 })
        .toBeVisible();
      expect(controls.begin).toHaveBeenCalledOnce();
      if (choice === "connect") {
        expect(controls.dispatch).not.toHaveBeenCalled();
        return;
      }
      await expect.element(screen.getByText("INBOX subscription not confirmed.")).toBeVisible();
      expect(controls.dispatch).toHaveBeenCalledWith(
        host,
        expect.objectContaining({
          command: "observation.subscription.create",
          payload: {
            expectedGmailGrantRevision: 3,
            sourceKind: "external.mail",
            targetKey: "gmail:" + accountId,
            credentialScopeKey: "synthetic",
            filterDigest: 'gmail:v2:{"label":"INBOX"}',
            ownerKind: "user_private",
            ownerId: "user",
            projectId: null,
          },
        }),
      );
      await screen.getByRole("button", { name: "Check INBOX request" }).click();
      expect(controls.dispatch.mock.calls[1]).toEqual(controls.dispatch.mock.calls[0]);
      await expect
        .element(screen.getByText("INBOX is already subscribed and remains paused."))
        .toBeVisible();
      // A delete can reach the projection before we see the earlier upsert.
      controls.watermarks = { "subscription:existing": 3 };
      await screen.getByRole("button", { name: "Refresh", exact: true }).click();
      await expect
        .element(screen.getByRole("button", { name: "Follow INBOX privately" }))
        .toBeVisible();
      await expect
        .element(screen.getByText("INBOX is already subscribed and remains paused."))
        .not.toBeInTheDocument();
      expect(controls.dispatch).toHaveBeenCalledTimes(2);
    },
  );

  it("offers only the missing INBOX step after reopening, without resuming paused mail", async () => {
    using _host = mockAccountHost(EnvironmentId.make("gmail-reopen"));
    const at = "2026-12-13T10:00:00.000Z";
    const account: ExternalAccountPublic = {
      accountId: "gmail.reopen",
      connectorKind: GMAIL_CONNECTOR_KIND,
      subject: "Personal mail",
      scopes: [GMAIL_READONLY_SCOPE],
      credentialScopeKey: "verified",
      status: "active",
      gmailGrantRevision: 2,
      createdAt: at,
      updatedAt: at,
      revokedAt: null,
    };
    controls.list.mockResolvedValue({ _tag: "Success", value: { accounts: [account] } });
    await using screen = await render(settings());
    const follow = screen.getByRole("button", { name: "Follow INBOX privately" });
    await expect.element(follow).toBeVisible();
    expect(controls.dispatch).not.toHaveBeenCalled();
    controls.subscriptions = {
      existing: {
        subscriptionId: ObservationSubscriptionId.make("existing"),
        sourceKind: "external.mail",
        targetKey: "gmail:gmail.reopen",
        credentialScopeKey: account.credentialScopeKey,
        filterDigest: 'gmail:v2:{"label":"INBOX"}',
        ownerKind: "user_private",
        ownerId: "user",
        projectId: null,
        exclusiveBotId: null,
        schedule: null,
        nextDueAt: null,
        status: "paused",
        version: EntityVersion.make(3),
        createdAt: at,
        updatedAt: at,
      },
    };
    await screen.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect
      .element(screen.getByText("INBOX is already subscribed and remains paused."))
      .toBeVisible();
    await expect.element(follow).not.toBeInTheDocument();
    expect(controls.dispatch).not.toHaveBeenCalled();
    expect(controls.begin).not.toHaveBeenCalled();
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
