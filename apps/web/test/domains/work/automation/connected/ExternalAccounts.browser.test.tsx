import type { ExternalAccountPublic } from "@exodus/contracts/observation";
import type { ObservationSubscription } from "@exodus/contracts/observation";
import { EntityVersion, ObservationSubscriptionId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  AccountRow,
  ExternalAccountsSettingsGate,
} from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

describe("External accounts", () => {
  it("keeps sign-in unavailable on the default atom registry", async () => {
    await using _screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <ExternalAccountsSettingsGate />
      </GTProvider>,
    );
    await expect
      .element(page.getByText("Sign-in is unavailable", { exact: false }))
      .toBeVisible();
    await expect
      .element(page.getByText("Calendar and mail collection is not registered", { exact: false }))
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
      .toBeVisible();
    await expect
      .element(page.getByText("Calendar and mail collection is not registered", { exact: false }))
      .toBeVisible();
    expect(page.getByRole("button", { name: "Begin sign-in" }).element().hasAttribute("disabled")).toBe(
      true,
    );
    expect(page.getByLabelText("Client ID").query()).toBeNull();

    await page.getByRole("button", { name: "Advanced settings" }).click();
    await expect.element(page.getByLabelText("Client ID")).toBeVisible();
    await expect.element(page.getByLabelText("Redirect URI")).toBeVisible();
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
    expect(page.getByRole("button", { name: "Disconnect" }).element().hasAttribute("disabled")).toBe(
      true,
    );
    await page.getByRole("button", { name: "Test connection" }).click();
    expect(onTest).toHaveBeenCalledOnce();
    expect(onRevoke).not.toHaveBeenCalled();
  });
});
