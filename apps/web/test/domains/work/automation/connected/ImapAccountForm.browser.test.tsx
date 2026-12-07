import { SecretProviderId } from "@exodus/contracts/access";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ImapAccountForm } from "~/domains/work/automation/sources/ImapAccountForm";
import { render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("only submits a configured secret reference, not a pasted app password", async () => {
  const onRegister = vi.fn(async () => true);
  await using _screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <ImapAccountForm
        sources={[
          {
            id: SecretProviderId.make("test-keychain"),
            label: "Test keychain",
            isReference: (value) => /^op:\/\/[^/]+\/[^/]+\/[^/]+$/.test(value),
            referencePlaceholder: "op://vault/item/field",
            invalidReferenceMessage: "Use a vault reference.",
          },
        ]}
        disabled={false}
        onRegister={onRegister}
      />
    </GTProvider>,
  );
  await page.getByLabelText("IMAP account label").fill("Fixture mailbox");
  await page.getByLabelText("IMAP hostname").fill("IMAP.EXAMPLE.INVALID");
  await page.getByLabelText("IMAP username").fill("reader@example.invalid");
  await page.getByRole("combobox", { name: "IMAP secret provider" }).click();
  await page.getByRole("option", { name: "Test keychain" }).click();
  const reference = page.getByLabelText("App password reference");
  await reference.fill("synthetic-pasted-password");
  await expect.element(page.getByRole("button", { name: "Register IMAP account" })).toBeDisabled();
  expect(onRegister).not.toHaveBeenCalled();
  await reference.fill("op://Test/Fixture/password");
  await page.getByRole("button", { name: "Register IMAP account" }).click();
  expect(onRegister).toHaveBeenCalledExactlyOnceWith({
    accountId: expect.stringMatching(/^standard-imap\./),
    connectorKind: "standard-imap",
    subject: "Fixture mailbox",
    hostname: "imap.example.invalid",
    user: "reader@example.invalid",
    passwordReference: { provider: "test-keychain", reference: "op://Test/Fixture/password" },
  });
  expect(JSON.stringify(onRegister.mock.calls)).not.toContain("synthetic-pasted-password");
});
