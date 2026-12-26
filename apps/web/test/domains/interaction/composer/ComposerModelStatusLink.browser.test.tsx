import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import type { ComposerModelSummary } from "~/domains/interaction/composer/composerTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { render } from "../../../render";
import { MAIN_PROJECTLESS_TARGET, PROVIDER_MAIN } from "./composer.test-fixtures";
import "~/ui/tokens.css";

describe("Composer blocking model status picker link", () => {
  it("opens the existing model picker directly from the unconfigured blocking prompt and keeps Manage models reachable", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const onSelectModel = vi.fn();
    const onManageModels = vi.fn();

    const unconfiguredSummary: ComposerModelSummary = {
      selection: null,
      modelLabel: "Choose model",
      blockedReason: "unconfigured",
      options: [
        {
          instanceId: PROVIDER_MAIN,
          model: "local/fixture-model",
          label: "Fixture Model",
        },
      ],
    };

    await using screen = await render(
      <ExodusComposer
        target={MAIN_PROJECTLESS_TARGET}
        store={store}
        modelSummary={unconfiguredSummary}
        onUpdateModel={onSelectModel}
        onManageModels={onManageModels}
      />,
      { router: false },
    );

    const input = screen.getByRole("textbox", { name: "Message composer" });
    await input.fill("Hello after configuring a model");
    await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
    await expect.element(screen.getByText("Model not configured")).toBeVisible();

    await screen.getByRole("button", { name: "Choose model", exact: true }).click();
    await expect.element(page.getByRole("menu", { name: "Models" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Manage models…" })).toBeVisible();

    await page.getByRole("menuitemradio", { name: /Fixture Model/ }).click();
    expect(onSelectModel).toHaveBeenCalledExactlyOnceWith(
      {
        instanceId: PROVIDER_MAIN,
        model: "local/fixture-model",
        effort: null,
      },
      expect.objectContaining({ command: expect.any(String) }),
    );
  });

  it("omits the choose-model action while model availability is still checking", async () => {
    const store = createInteractionTargetStore({ storage: null });
    const checkingSummary: ComposerModelSummary = {
      selection: null,
      modelLabel: "Choose model",
      blockedReason: "unknown",
    };

    await using screen = await render(
      <ExodusComposer
        target={MAIN_PROJECTLESS_TARGET}
        store={store}
        modelSummary={checkingSummary}
      />,
      { router: false },
    );

    await screen.getByRole("textbox", { name: "Message composer" }).fill("Wait for check");
    await expect.element(screen.getByText("Checking model availability…")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Choose model", exact: true }))
      .not.toBeInTheDocument();
  });
});
