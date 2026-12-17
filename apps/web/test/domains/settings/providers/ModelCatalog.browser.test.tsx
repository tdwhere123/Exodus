import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import { buildUpstreamProviderAuthItems } from "~/domains/settings/providers/providerAuthModel";
import "~/index.css";
import { render } from "../../../render";

const instanceId = ProviderInstanceId.make("pi");
const catalog = Array.from({ length: 412 }, (_, i) => ({
  instanceId,
  id: `openrouter/${i % 2 ? "z-ai" : "moonshotai"}/series-${i}`,
  name: `Series ${i}`,
  favorite: i === 411,
  visible: i !== 410,
}));
const directory = {
  ...buildUpstreamProviderAuthItems().find((item) => item.id === "openrouter")!,
  status: "connected" as const,
  connected: true,
  modelCount: catalog.length,
  models: catalog,
};
function setup() {
  const choose = vi.fn();
  const fallback = vi.fn();
  const visibility = vi.fn();
  const favorite = vi.fn();
  const ui = (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ProvidersModelsSection
        models={{
          runtime: { version: "Pi", status: "healthy" },
          providers: [],
          availableModels: catalog
            .filter((m) => m.visible)
            .map((m) => ({
              ...m,
              label: m.name,
              providerName: "OpenRouter",
            })),
          defaultModelId: catalog[0]!.id,
          defaultInstanceId: instanceId,
          fallbackModelId: null,
          reasoningEffort: "medium",
        }}
        providerDirectory={[directory]}
        initialExpandedProviderId="openrouter"
        onChangeDefaultModel={choose}
        onChangeFallbackModel={fallback}
        onToggleModelVisibility={visibility}
        onToggleModelFavorite={favorite}
      />
    </GTProvider>
  );
  return { ui, choose, fallback, visibility, favorite };
}

it("bounds large provider lists and filters the entire catalog without changing picker preferences", async () => {
  const { ui, choose, favorite, visibility } = setup();
  await using screen = await render(ui, { router: false });
  const row = screen.getByTestId("provider-row-openrouter");
  const count = () => row.element().querySelectorAll('[data-slot="provider-model-row"]').length;
  expect(count()).toBe(8);
  await row.getByRole("button", { name: "Next page" }).click();
  await expect.element(row.getByText("Series 8", { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Favorites", exact: true }).click();
  expect(count()).toBe(1);
  await row.getByRole("button", { name: "Remove Series 411 from favorites" }).click();
  expect(favorite).toHaveBeenCalledWith(catalog[411]);
  await row.getByRole("button", { name: "Hidden models" }).click();
  await row.getByRole("switch", { name: "Show Series 410 in model picker" }).click();
  expect(visibility).toHaveBeenCalledWith(catalog[410], true);
  await row.getByRole("button", { name: "Hidden models" }).click();
  await row.getByRole("combobox", { name: "Model publisher" }).click();
  await page.getByRole("option", { name: "z-ai" }).click();
  await row.getByRole("searchbox").fill("SERIES 41");
  expect(
    Array.from(
      row.element().querySelectorAll('[data-slot="provider-model-name"]'),
      (item) => item.textContent,
    ),
  ).toEqual(["Series 41", "Series 141", "Series 241", "Series 341", "Series 411"]);
  await row.getByRole("searchbox").fill("series-411");
  expect(count()).toBe(1);
  expect(choose).not.toHaveBeenCalled();
  await row.getByRole("button", { name: "Use Series 411 for titles and Git text" }).click();
  expect(choose).toHaveBeenCalledWith(catalog[411]);
});

it("searches the text and project selectors by slug and keeps clearing a fallback separate", async () => {
  const { ui, choose, fallback } = setup();
  await using screen = await render(ui, { router: false });
  await screen.getByRole("button", { name: "Text generation model", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Text generation model" });
  await picker.getByRole("searchbox").fill("z-ai/series-411");
  await picker.getByRole("button", { name: /Series 411/ }).click();
  expect(choose).toHaveBeenCalledWith(
    expect.objectContaining({ instanceId, id: catalog[411]!.id }),
  );
  await screen.getByRole("button", { name: "Project fallback model" }).click();
  await page
    .getByRole("dialog", { name: "Project fallback model" })
    .getByRole("button", { name: "None", exact: true })
    .click();
  expect(fallback).toHaveBeenCalledWith(null);
  expect(choose).toHaveBeenCalledTimes(1);
});
