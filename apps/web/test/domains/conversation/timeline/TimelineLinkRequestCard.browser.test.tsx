import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  linkableMachines,
  type Discovery,
  type EnvironmentPresentation,
  type LinkRequestItem,
} from "@exodus/client-runtime/host/connection";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  TimelineLinkRequestCard,
  type TimelineLinkRequestCardProps,
} from "~/domains/conversation/timeline/requests/TimelineLinkRequestCard";
import "~/ui/tokens.css";
import { act, render } from "../../../render";
import { firstBinding, secondBinding, turnItemBase } from "./timeline.test-fixtures";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const item: LinkRequestItem = {
  ...turnItemBase("link-request", 1, firstBinding, { status: "waiting", completedAt: null }),
  type: "link_request",
  reason: "Connect the staging machine.",
  linkStatus: "pending",
};

const address = "https://staging.example.test";

function card(props: TimelineLinkRequestCardProps, sibling?: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineLinkRequestCard {...props} />
      {sibling}
    </GTProvider>
  );
}

function knownMachine(id: string, label: string, url: string) {
  const environmentId = EnvironmentId.make(id);
  const target = { environmentId, label, connectionId: `${id}-direct` };
  return {
    environmentId,
    entry: {
      target: new BearerConnectionTarget(target),
      profile: Option.some(
        new BearerConnectionProfile({ ...target, httpBaseUrl: url, wsBaseUrl: url }),
      ),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    serverConfig: null,
    refusedRouteIds: [],
  } satisfies EnvironmentPresentation & { environmentId: EnvironmentId };
}

describe("TimelineLinkRequestCard", () => {
  it("shows Settings guidance and allows declining when Linked environments is disabled", async () => {
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, linkedEnvironmentsOffered: false, onAnswer }), {
      router: false,
    });

    await expect
      .element(
        screen.getByText("Turn on Linked environments in Settings to connect another machine."),
      )
      .toBeVisible();
    expect(screen.getByRole("button", { name: "Link machine" }).query()).toBeNull();
    expect(screen.getByLabelText("One-time pairing code").query()).toBeNull();
    await screen.getByRole("button", { name: "Decline", exact: true }).click();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" },
    });
  });

  it("discards the code when Linked environments is disabled while editing", async () => {
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const code = screen.getByLabelText("One-time pairing code");
    await code.fill("unsaved-code");
    const removedCode = code.element() as HTMLInputElement;

    await screen.rerender(card({ item, linkedEnvironmentsOffered: false, onAnswer }));
    expect(code.query()).toBeNull();
    expect(removedCode.value).toBe("");
    expect(removedCode.defaultValue).toBe("");

    await screen.rerender(card({ item, onAnswer }));
    await expect.element(code).toHaveValue("");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("offers known and Relay machines and requires explicit selection of elevated access", async () => {
    const host = knownMachine("host", "Current machine", "https://current.example.test");
    const loopback = knownMachine("loopback", "Loopback only", "http://127.0.0.1:3773");
    const staging = knownMachine("staging", "Staging machine", address);
    const relay: Discovery.RelayDiscoveredEnvironment = {
      environment: {
        environmentId: EnvironmentId.make("relay"),
        label: "Relay machine",
        endpoint: {
          httpBaseUrl: "https://relay.example.test",
          wsBaseUrl: "wss://relay.example.test",
          providerKind: "cloudflare_tunnel",
        },
        linkedAt: "2026-01-01T00:00:00.000Z",
      },
      availability: "online",
      status: Option.none(),
      error: Option.none(),
    };
    const machines = linkableMachines({
      environments: [host, loopback, staging],
      threadEnvironmentId: host.environmentId,
      links: [],
      connect: new Map([[relay.environment.environmentId, relay]]),
    });
    const onMintPairingCode = vi.fn(async () => ({ ok: true as const, credential: "minted-code" }));
    const onAnswer = vi.fn();
    await using screen = await render(
      card({
        item: { ...item, requestedAccess: "full-access" },
        machines,
        onMintPairingCode,
        onAnswer,
      }),
      { router: false },
    );

    const supervised = screen.getByRole("radio", { name: /^Supervised/ });
    const fullAccess = screen.getByRole("radio", { name: /^Full access/ });
    await expect.element(supervised).toBeChecked();
    await expect.element(fullAccess).not.toBeChecked();

    await screen.getByRole("combobox").click();
    await expect.element(page.getByRole("option", { name: "Relay machine" })).toBeVisible();
    expect(page.getByRole("option", { name: "Current machine" }).query()).toBeNull();
    expect(page.getByRole("option", { name: "Loopback only" }).query()).toBeNull();
    await page.getByRole("option", { name: "Staging machine", exact: true }).click();
    await screen.getByText("Full access", { exact: true }).click();
    await expect.element(fullAccess).toBeChecked();
    await screen.getByRole("button", { name: "Link machine" }).click();

    expect(onMintPairingCode).toHaveBeenCalledExactlyOnceWith(staging.environmentId, "full-access");
    await expect.poll(() => onAnswer.mock.calls.length).toBe(1);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: {
        type: "link",
        environmentId: staging.environmentId,
        label: "Staging machine",
        urls: [address],
        access: "full-access",
        pairingCode: "minted-code",
      },
    });
  });

  it("clears a manual code on submit, blocks duplicate dispatch, and preserves composer focus", async () => {
    const response = Promise.withResolvers<{ ok: true }>();
    const onAnswer = vi.fn(() => response.promise);
    const composer = <textarea aria-label="Composer" />;
    await using screen = await render(card({ item, onAnswer }, composer), { router: false });
    const code = screen.getByLabelText("One-time pairing code");
    const link = screen.getByRole("button", { name: "Link machine" });
    const composerInput = screen.getByRole("textbox", { name: "Composer" });

    await screen.getByLabelText("Address", { exact: true }).fill(address);
    await code.fill("fixture-pairing-code");
    const linkButton = link.element() as HTMLButtonElement;
    await act(() => {
      linkButton.click();
      linkButton.form?.requestSubmit();
    });

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: {
        type: "link",
        urls: [address],
        access: "approval-required",
        pairingCode: "fixture-pairing-code",
      },
    });
    await expect.element(code).toHaveValue("");
    await expect.element(link).toBeDisabled();
    await expect
      .element(screen.getByRole("region", { name: "Link a machine" }))
      .toHaveAttribute("data-request-status", "pending");

    await composerInput.fill("Next message");
    await expect.element(composerInput).toHaveFocus();
    await act(() => response.resolve({ ok: true }));
    await expect.element(composerInput).toHaveFocus();
    await screen.rerender(card({ item: { ...item, linkStatus: "linked" }, onAnswer }, composer));
    await expect.element(screen.getByText("Linked a machine", { exact: true })).toBeVisible();
    await expect.element(composerInput).toHaveFocus();
  });

  it("clears an unsent pairing code when declining", async () => {
    const response = Promise.withResolvers<{ ok: true }>();
    const onAnswer = vi.fn(() => response.promise);
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const code = screen.getByLabelText("One-time pairing code");

    await code.fill("declined-code");
    await screen.getByRole("button", { name: "Decline", exact: true }).click();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" },
    });
    await expect.element(code).toHaveValue("");
    await act(() => response.resolve({ ok: true }));
    await screen.rerender(card({ item: { ...item, linkStatus: "declined" }, onAnswer }));
    await expect.element(screen.getByText("Declined", { exact: true })).toBeVisible();
    expect(code.query()).toBeNull();
  });

  it("allows a new manual code after offline minting and keeps a dropped answer retryable", async () => {
    const staging = knownMachine("staging", "Staging machine", address);
    const machines = linkableMachines({
      environments: [staging],
      threadEnvironmentId: null,
      links: [],
      connect: new Map(),
    });
    const onMintPairingCode = vi.fn().mockRejectedValueOnce(new Error("The machine went offline"));
    const onAnswer = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disconnected while sending first-manual-code"))
      .mockResolvedValueOnce({ ok: true });
    await using screen = await render(
      card({ item: { ...item, hint: "Staging machine" }, machines, onMintPairingCode, onAnswer }),
      { router: false },
    );
    const code = screen.getByLabelText("One-time pairing code");
    const link = screen.getByRole("button", { name: "Link machine" });
    const error = screen.getByRole("alert");

    await link.click();
    await expect.element(error).toHaveTextContent("Could not answer the request. Try again.");
    expect(error.element().textContent?.trim()).toBe("Could not answer the request. Try again.");
    expect(onAnswer).not.toHaveBeenCalled();
    await expect.element(link).toBeDisabled();
    await code.fill("first-manual-code");
    await link.click();
    await expect.element(error).toHaveTextContent("Could not answer the request. Try again.");
    expect(error.element().textContent?.trim()).toBe("Could not answer the request. Try again.");
    await expect.element(code).toHaveValue("");
    await expect
      .element(screen.getByRole("region", { name: "Link a machine" }))
      .toHaveAttribute("data-request-status", "pending");

    await code.fill("new-manual-code");
    await link.click();
    expect(onMintPairingCode).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        answer: expect.objectContaining({ pairingCode: "new-manual-code" }),
      }),
    );
    expect(error.query()).toBeNull();
  });

  it.each([
    { name: "inherited history", update: { visibility: "inherited" } },
    { name: "disabled linking", update: { linkedEnvironmentsOffered: false } },
  ] as const)("discards a pairing code minted after switching to $name", async ({ update }) => {
    const staging = knownMachine("staging", "Staging machine", address);
    const machines = linkableMachines({
      environments: [staging],
      threadEnvironmentId: null,
      links: [],
      connect: new Map(),
    });
    const response = Promise.withResolvers<{ ok: true; credential: string }>();
    const onMintPairingCode = vi.fn(() => response.promise);
    const onAnswer = vi.fn();
    const props = {
      item: { ...item, environmentId: staging.environmentId },
      machines,
      onMintPairingCode,
      onAnswer,
    };
    await using screen = await render(card(props), { router: false });
    const link = screen.getByRole("button", { name: "Link machine" });

    await link.click();
    expect(onMintPairingCode).toHaveBeenCalledExactlyOnceWith(
      staging.environmentId,
      "approval-required",
    );
    await screen.rerender(card({ ...props, ...update }));
    expect(link.query()).toBeNull();

    await act(() => response.resolve({ ok: true, credential: "late-code" }));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it.each(["Pairing code expired", "The target stopped answering while linking"])(
    "shows the projected failure %s and accepts a fresh code on a new request",
    async (failure) => {
      const onAnswer = vi.fn();
      await using screen = await render(
        card({ item: { ...item, linkStatus: "failed", failure }, onAnswer }),
        { router: false },
      );
      const code = screen.getByLabelText("One-time pairing code");

      await expect
        .element(screen.getByText(`Could not link: ${failure}`, { exact: true }))
        .toBeVisible();
      expect(code.query()).toBeNull();
      const next = { ...item, id: turnItemBase("retry-link", 2).id, url: address };
      await screen.rerender(card({ item: next, onAnswer }));
      await expect.element(code).toHaveValue("");
      await code.fill("fresh-code");
      await screen.getByRole("button", { name: "Link machine" }).click();
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
        threadId: item.threadId,
        turnItemId: next.id,
        answer: {
          type: "link",
          urls: [address],
          access: "approval-required",
          pairingCode: "fresh-code",
        },
      });
    },
  );

  it("clears unsaved pairing codes on item switch, thread switch, and unmount", async () => {
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const code = screen.getByLabelText("One-time pairing code");
    const next = { ...item, id: turnItemBase("next-link", 2).id };
    const otherThread = { ...next, threadId: turnItemBase("next-link", 2, secondBinding).threadId };

    await code.fill("item-code");
    const oldItemCode = code.element() as HTMLInputElement;
    await screen.rerender(card({ item: next, onAnswer }));
    await expect.element(code).toHaveValue("");
    expect(oldItemCode.value).toBe("");

    await code.fill("thread-code");
    const oldThreadCode = code.element() as HTMLInputElement;
    await screen.rerender(card({ item: otherThread, onAnswer }));
    await expect.element(code).toHaveValue("");
    expect(oldThreadCode.value).toBe("");

    await code.fill("unmount-code");
    const unmountedCode = code.element() as HTMLInputElement;
    await screen.unmount();
    expect(unmountedCode.value).toBe("");
    expect(unmountedCode.defaultValue).toBe("");
    expect(onAnswer).not.toHaveBeenCalled();
  });
});
