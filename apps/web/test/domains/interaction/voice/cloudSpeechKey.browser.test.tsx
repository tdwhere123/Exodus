import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { CloudSpeechKeyField } from "~/domains/interaction/voice/environmentSpeechSettings";
import { render } from "../../../render";

await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function KeyHarness(props: { readonly saved: string[] }) {
  const [configured, setConfigured] = useState(false);
  return (
    <CloudSpeechKeyField
      configured={configured}
      disabled={false}
      onSave={async (key) => {
        props.saved.push(key);
        setConfigured(true);
        return true;
      }}
      onClear={async () => {
        setConfigured(false);
        return true;
      }}
    />
  );
}

it("does not keep a saved cloud speech key in the field", async () => {
  const secret = "sk-live-secret";
  const saved: string[] = [];
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <KeyHarness saved={saved} />
    </GTProvider>,
    { router: false },
  );

  const field = screen.getByRole("textbox", { name: "Cloud speech API key" });
  await userEvent.fill(field, secret);
  await userEvent.click(screen.getByRole("button", { name: "Save key" }));

  expect(saved).toEqual([secret]);
  await expect.element(field).toHaveValue("");
  expect(screen.container.textContent ?? "").not.toContain(secret);
  expect(screen.container.textContent ?? "").toContain("Key saved");
});
