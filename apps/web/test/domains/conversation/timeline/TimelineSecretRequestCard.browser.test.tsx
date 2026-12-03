import type { SecretRequestItem, SecretRequestSource } from "@exodus/client-runtime/access";
import { SecretProviderId } from "@exodus/contracts/access";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  TimelineSecretRequestCard,
  type TimelineSecretRequestCardProps,
} from "~/domains/conversation/timeline/requests/TimelineSecretRequestCard";
import "~/ui/tokens.css";
import { act, render } from "../../../render";
import { firstBinding, secondBinding, turnItemBase } from "./timeline.test-fixtures";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const item: SecretRequestItem = {
  ...turnItemBase("secret-request", 1, firstBinding, { status: "waiting", completedAt: null }),
  type: "secret_request",
  label: "Webhook secret",
  reason: "Verify webhook signatures.",
  secretStatus: "pending",
};

function card(props: TimelineSecretRequestCardProps, sibling?: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineSecretRequestCard {...props} />
      {sibling}
    </GTProvider>
  );
}

function secretField(screen: Awaited<ReturnType<typeof render>>) {
  return screen
    .getByRole("region", { name: item.label })
    .getByLabelText(item.label, { exact: true });
}

describe("TimelineSecretRequestCard", () => {
  it("clears a single value while saving and accepts only one submit in the same turn", async () => {
    const response = Promise.withResolvers<{ ok: true }>();
    const onAnswer = vi.fn(() => response.promise);
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const input = secretField(screen);
    const save = screen.getByRole("button", { name: "Save", exact: true });

    await expect
      .element(screen.getByText("Stored securely, never shown to the agent"))
      .toBeVisible();
    await input.fill("fixture-secret");
    const saveButton = save.element() as HTMLButtonElement;
    await act(() => {
      saveButton.click();
      saveButton.form?.requestSubmit();
    });

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      type: "save",
      values: { "": "fixture-secret" },
    });
    await expect.element(input).toHaveValue("");
    expect(saveButton.disabled).toBe(true);
    await expect
      .element(screen.getByRole("region", { name: item.label }))
      .toHaveAttribute("data-request-status", "pending");

    await act(() => response.resolve({ ok: true }));
    await screen.rerender(card({ item: { ...item, secretStatus: "saved" }, onAnswer }));
    await expect.element(screen.getByText("Saved securely and kept private")).toBeVisible();
    expect(input.query()).toBeNull();
  });

  it("submits cleartext and masked fields together and only exposes a safe setup link", async () => {
    const setupUrl = "https://registry.example.test/setup";
    const fileItem: SecretRequestItem = {
      ...item,
      label: "Registry credentials",
      delivery: "file",
      url: setupUrl,
      fields: [
        { name: "email", label: "Account email", secret: false },
        { name: "token", label: "Access token", secret: true },
      ],
    };
    const onAnswer = vi.fn();
    await using screen = await render(card({ item: fileItem, onAnswer }), { router: false });
    const email = screen.getByLabelText("Account email");
    const token = screen.getByLabelText("Access token", { exact: true });
    const setup = screen.getByRole("link", { name: "registry.example.test" });

    await expect.element(email).toHaveAttribute("type", "text");
    await expect.element(token).toHaveAttribute("type", "password");
    await expect.element(setup).toHaveAttribute("href", setupUrl);
    await expect
      .element(
        screen.getByText(
          "Kept out of chat, in private files this agent's commands can read for 24 hours",
        ),
      )
      .toBeVisible();

    await screen.rerender(card({ item: { ...fileItem, url: "javascript:alert(1)" }, onAnswer }));
    expect(screen.getByRole("link").query()).toBeNull();
    await email.fill("fixture@example.test");
    await token.fill("fixture-token");
    await screen.getByRole("button", { name: "Show Access token" }).click();
    await expect.element(token).toHaveAttribute("type", "text");
    await screen.getByRole("button", { name: "Hide Access token" }).click();
    await expect.element(token).toHaveAttribute("type", "password");
    await screen.getByRole("button", { name: "Save", exact: true }).click();

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      type: "save",
      values: { email: "fixture@example.test", token: "fixture-token" },
    });
    await expect.element(email).toHaveValue("");
    await expect.element(token).toHaveValue("");
  });

  it("requires a provider reference with valid syntax before saving", async () => {
    const source: SecretRequestSource = {
      id: SecretProviderId.make("fixture-vault"),
      label: "Fixture vault",
      isReference: (reference) => /^op:\/\/[^/]+\/[^/]+\/[^/]+$/.test(reference),
      referencePlaceholder: "op://vault/item/field",
      invalidReferenceMessage: "Enter a vault, item, and field.",
    };
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, onAnswer, sources: [source] }), {
      router: false,
    });
    await screen.getByRole("tab", { name: "Vault reference" }).click();
    const reference = screen.getByRole("textbox", { name: "Fixture vault reference" });
    const save = screen.getByRole("button", { name: "Save", exact: true });

    await reference.fill("op://vault");
    await expect.element(reference).toHaveAttribute("aria-invalid", "true");
    await expect.element(save).toBeDisabled();
    await reference.fill("op://vault/item/field");
    await save.click();

    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({
      type: "reference",
      source,
      reference: "op://vault/item/field",
    });
    await expect.element(reference).toHaveValue("");
  });

  it("immediately removes the editable form when the same request becomes inherited", async () => {
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const input = secretField(screen);
    await input.fill("unsaved-local-secret");
    const localInput = input.element() as HTMLInputElement;

    await screen.rerender(card({ item, onAnswer, visibility: "inherited" }));

    expect(localInput.isConnected).toBe(false);
    expect(localInput.value).toBe("");
    expect(localInput.defaultValue).toBe("");
    expect(screen.getByRole("button", { name: "Save", exact: true }).query()).toBeNull();
    await expect
      .element(screen.getByText("Waiting for an answer in the original thread"))
      .toBeVisible();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("sanitizes a disconnect and lets the user retry while the request stays pending", async () => {
    const onAnswer = vi
      .fn()
      .mockRejectedValueOnce(new Error("Connection closed while sending fixture-secret"))
      .mockResolvedValueOnce({ ok: true });
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const input = secretField(screen);
    const save = screen.getByRole("button", { name: "Save", exact: true });
    const error = screen.getByRole("alert");

    await input.fill("fixture-secret");
    await save.click();
    await expect.element(error).toHaveTextContent("Could not answer the request. Try again.");
    expect(error.element().textContent?.trim()).toBe("Could not answer the request. Try again.");
    await expect.element(input).toHaveValue("");
    await expect
      .element(screen.getByRole("region", { name: item.label }))
      .toHaveAttribute("data-request-status", "pending");
    await input.fill("replacement-secret");
    await save.click();

    expect(onAnswer).toHaveBeenNthCalledWith(2, {
      type: "save",
      values: { "": "replacement-secret" },
    });
    expect(error.query()).toBeNull();
  });

  it("clears unsaved input on item switch, thread switch, and unmount", async () => {
    const onAnswer = vi.fn();
    await using screen = await render(card({ item, onAnswer }), { router: false });
    const input = secretField(screen);
    const next = { ...item, id: turnItemBase("next-secret", 2).id };
    const otherThread = {
      ...next,
      threadId: turnItemBase("next-secret", 2, secondBinding).threadId,
    };

    await input.fill("item-draft");
    const oldItemInput = input.element() as HTMLInputElement;
    await screen.rerender(card({ item: next, onAnswer }));
    await expect.element(input).toHaveValue("");
    expect(oldItemInput.value).toBe("");

    await input.fill("thread-draft");
    const oldThreadInput = input.element() as HTMLInputElement;
    await screen.rerender(card({ item: otherThread, onAnswer }));
    await expect.element(input).toHaveValue("");
    expect(oldThreadInput.value).toBe("");

    await input.fill("unmount-draft");
    const unmountedInput = input.element() as HTMLInputElement;
    await screen.unmount();
    expect(unmountedInput.value).toBe("");
    expect(unmountedInput.defaultValue).toBe("");
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("clears a draft on decline and leaves the composer focused through a late receipt", async () => {
    const response = Promise.withResolvers<{ ok: true }>();
    const onAnswer = vi.fn(() => response.promise);
    const composer = <textarea aria-label="Composer" />;
    await using screen = await render(card({ item, onAnswer }, composer), { router: false });
    const input = secretField(screen);
    const composerInput = screen.getByRole("textbox", { name: "Composer" });

    await input.fill("declined-draft");
    await screen.getByRole("button", { name: "Decline", exact: true }).click();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ type: "decline" });
    await expect.element(input).toHaveValue("");
    await composerInput.fill("Next message");
    await expect.element(composerInput).toHaveFocus();

    await act(() => response.resolve({ ok: true }));
    await expect.element(composerInput).toHaveFocus();
    await screen.rerender(
      card({ item: { ...item, secretStatus: "declined" }, onAnswer }, composer),
    );
    await expect.element(screen.getByText("Declined", { exact: true })).toBeVisible();
    await expect.element(composerInput).toHaveFocus();
  });
});
