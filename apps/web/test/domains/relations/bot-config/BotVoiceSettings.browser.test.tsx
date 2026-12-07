import type { BotVoiceProfile } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { BotVoiceSettings } from "~/domains/relations/bot-config/voice/BotVoiceSettings";
import type { BotVoiceSettingsProps } from "~/domains/relations/bot-config/botConfigTypes";
import { render } from "../../../render";

function view(props: Partial<BotVoiceSettingsProps> = {}) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <BotVoiceSettings
        profile={null}
        disabled={false}
        saving={false}
        onSave={vi.fn()}
        {...props}
      />
    </GTProvider>
  );
}

async function selectProvider(name: string) {
  await page.getByRole("combobox", { name: "Voice provider" }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

it("waits for an explicit valid save and sends the normalized voice without enabling auto speak", async () => {
  const onSave = vi.fn();
  await using _screen = await render(view({ onSave }), { router: false });
  expect(onSave).not.toHaveBeenCalled();
  await selectProvider("System");
  const save = page.getByRole("button", { name: "Save voice" });
  await expect.element(save).toBeDisabled();
  await page.getByRole("textbox", { name: "Voice ID" }).fill("  fixture-local  ");
  const speed = page.getByRole("spinbutton", { name: "Speaking speed" });
  await speed.fill("2.25");
  await expect.element(save).toBeDisabled();
  await speed.fill("1.25");
  expect(onSave).not.toHaveBeenCalled();
  await save.click();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({
    provider: "system",
    voiceId: "fixture-local",
    rate: 1.25,
    autoSpeak: false,
  });
});

it("preserves existing flags and hides an unsupported ElevenLabs speed; clear is explicit", async () => {
  const profile = {
    provider: "elevenlabs",
    voiceId: "old-voice",
    rate: 0.75,
    autoSpeak: true,
  } satisfies BotVoiceProfile;
  const onSave = vi.fn();
  await using screen = await render(view({ profile, onSave }), { router: false });
  await expect
    .element(page.getByRole("spinbutton", { name: "Speaking speed" }))
    .not.toBeInTheDocument();
  await page.getByRole("textbox", { name: "Voice ID" }).fill("new-voice");
  await page.getByRole("button", { name: "Save voice" }).click();
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ ...profile, voiceId: "new-voice" });
  await selectProvider("No voice");
  expect(onSave).toHaveBeenCalledTimes(1);
  await page.getByRole("button", { name: "Remove voice" }).click();
  expect(onSave).toHaveBeenLastCalledWith(null);
  await screen.rerender(view({ profile, disabled: true, onSave }));
  await expect.element(page.getByRole("combobox", { name: "Voice provider" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Remove voice" })).toBeDisabled();
});
