import type { ExternalAccountPublic } from "@exodus/contracts/observation";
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
import { listExternalAccounts } from "~/domains/environment/observation/observationQueries";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { act, render } from "../../../../render";

type ListResult =
  | {
      readonly _tag: "Success";
      readonly value: { readonly accounts: readonly ExternalAccountPublic[] };
    }
  | { readonly _tag: "Failure" };

const controls = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  listeners: new Set<() => void>(),
  list: vi.fn<
    (
      input: { readonly environmentId: EnvironmentId },
      call: { readonly signal: AbortSignal },
    ) => Promise<ListResult>
  >(),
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
    useAtomCommand: (command: unknown, ...args: never[]) =>
      command === listExternalAccounts
        ? controls.list
        : (original.useAtomCommand as (...args: unknown[]) => unknown)(command, ...args),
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

  it("keeps sign-in unavailable on the default atom registry", async () => {
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ExternalAccountsSettingsGate />
      </GTProvider>,
    );
    await expect
      .element(page.getByText("Sign-in is unavailable", { exact: false }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Gmail", exact: true }).click();
    await expect.element(page.getByText("Sign-in is unavailable", { exact: false })).toBeVisible();
    await expect
      .element(page.getByText("Connect to a workspace host", { exact: false }))
      .toBeVisible();
  });

  it("keeps sign-in unavailable and hides the client ID until advanced settings", async () => {
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AppAtomRegistryProvider>
          <ExternalAccountsSettingsGate />
        </AppAtomRegistryProvider>
      </GTProvider>,
    );

    await expect
      .element(page.getByText("Sign-in is unavailable", { exact: false }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Gmail", exact: true }).click();
    await expect.element(page.getByText("Sign-in is unavailable", { exact: false })).toBeVisible();
    await expect.element(page.getByText("gmail.readonly", { exact: true })).toBeVisible();
    expect(
      page.getByText("Calendar and mail collection is not registered", { exact: false }).query(),
    ).toBeNull();
    expect(
      page.getByRole("button", { name: "Begin sign-in" }).element().hasAttribute("disabled"),
    ).toBe(true);
    expect(page.getByLabelText("Client ID").query()).toBeNull();
    expect(page.getByText("No external accounts yet.").query()).toBeNull();
    expect(controls.list).not.toHaveBeenCalled();

    await page.getByRole("button", { name: "Advanced settings" }).click();
    await expect.element(page.getByLabelText("Client ID")).toBeVisible();
    await expect.element(page.getByLabelText("Redirect URI")).toBeVisible();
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

    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <AccountRow
          account={account}
          subscriptions={[subscription]}
          busy={false}
          onTest={onTest}
          onRevoke={onRevoke}
        />
      </GTProvider>,
    );

    await expect
      .element(page.getByText("Collection cannot continue", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("primary", { exact: false })).toBeVisible();
    expect(
      page.getByRole("button", { name: "Disconnect" }).element().hasAttribute("disabled"),
    ).toBe(true);
    await page.getByRole("button", { name: "Test connection" }).click();
    expect(onTest).toHaveBeenCalledOnce();
    expect(onRevoke).not.toHaveBeenCalled();
  });
});
