import { AnchorId, BindingId, TurnItemId } from "@exodus/contracts/protocol/identity";
import type { TimelineHandoffDetails } from "@exodus/contracts/conversation";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { TimelineHandoffDivider } from "~/domains/conversation/handoff/TimelineHandoffDivider";
import "~/index.css";

import { render } from "../../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("expands a quiet project-switch disclosure with real 1-line source previews and jump action", async () => {
  const userSource: TimelineHandoffDetails["sources"][number] = {
    bindingId: BindingId.make("bind-1"),
    turnItemId: TurnItemId.make("turn-1"),
    author: "user",
    preview: "Keep the editorial divider quiet and show one line of each carried-over turn.",
  };
  const assistantSource: TimelineHandoffDetails["sources"][number] = {
    bindingId: BindingId.make("bind-1"),
    turnItemId: TurnItemId.make("turn-2"),
    author: "assistant",
  };
  const load = vi.fn(async (): Promise<TimelineHandoffDetails> => ({
    status: "delivered",
    summary: "Carried project notes from the prior segment.",
    sources: [userSource, assistantSource],
    hasOmissions: false,
  }));
  const onJump = vi.fn();

  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 640, padding: 16 }}>
        <TimelineHandoffDivider
          kind="segment-switch"
          projectName="Exodus"
          projectDetail={{
            anchorId: AnchorId.make("anchor-1"),
            load,
            onJump,
          }}
        />
      </div>
    </GTProvider>,
    { router: false },
  );

  const trigger = screen.getByRole("button", { name: /Switched to Exodus.*Carried-over context/ });
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();

  await expect
    .element(screen.getByText("Carried project notes from the prior segment."))
    .toBeVisible();
  await expect.element(screen.getByText("2 earlier messages carried over")).toBeVisible();
  await expect.element(screen.getByText("You", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Assistant", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(userSource.preview!)).toBeVisible();
  await expect.element(screen.getByText("Earlier reply 2", { exact: true })).toBeVisible();

  await screen.getByRole("button", { name: /Jump to source:.*Keep the editorial divider/ }).click();
  expect(onJump).toHaveBeenCalledExactlyOnceWith(userSource);

  await screen.getByRole("button", { name: /Jump to source: Earlier reply 2/ }).click();
  expect(onJump).toHaveBeenLastCalledWith(assistantSource);
});
