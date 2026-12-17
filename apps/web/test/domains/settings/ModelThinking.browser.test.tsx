import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import { DEFAULT_SERVER_SETTINGS, type ServerProvider } from "@exodus/contracts/host";
import { ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { it, expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../render";
import "~/index.css";
import { ProvidersModelsSection } from "~/domains/settings/ProvidersModelsSection";
import { mapModelsFromProviders } from "~/domains/settings/connected/settingsProjection";

it("shows independent Host levels for the same slug across instances and hides unsupported controls", async () => {
  await page.viewport(1040, 800);
  const a = ProviderInstanceId.make("pi");
  const b = ProviderInstanceId.make("pi-two");
  const slug = "demo/a";
  const providers: ServerProvider[] = [a, b].map((instanceId) => ({
    instanceId,
    driver: PI_DRIVER_KIND,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    version: "1.4.0",
    checkedAt: "2026-12-14T00:00:00Z",
    slashCommands: [],
    skills: [],
    models: [
      {
        slug,
        name: "Shared",
        isCustom: false,
        capabilities: {
          optionDescriptors: [
            {
              id: "thinking",
              type: "select",
              label: "Thinking",
              options:
                instanceId === a
                  ? [
                      { id: "off", label: "Off" },
                      { id: "high", label: "High" },
                    ]
                  : [{ id: "max", label: "Max" }],
            },
          ],
        },
      },
      {
        slug: "demo/b",
        name: "Without reasoning",
        isCustom: false,
        capabilities: { optionDescriptors: [] },
      },
      { slug: "custom", name: "Unknown", isCustom: true, capabilities: null },
    ],
  }));
  const changed = vi.fn();
  const view = (model: string, saved?: string) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ProvidersModelsSection
        models={mapModelsFromProviders({
          providers,
          serverSettings: {
            ...DEFAULT_SERVER_SETTINGS,
            textGenerationModelSelection: {
              instanceId: a,
              model,
              ...(saved ? { options: [{ id: "reasoningEffort", value: saved }] } : {}),
            },
            fallbackModelSelection: {
              instanceId: b,
              model: slug,
              options: [{ id: "thinking", value: "max" }],
            },
          },
        })}
        onChangeReasoningEffort={changed}
      />
    </GTProvider>
  );
  await using screen = await render(view(slug, "high"), { router: false });
  const primary = screen.getByRole("combobox", { name: "Title and Git reasoning" });
  const fallback = screen.getByRole("combobox", { name: "Fallback reasoning" });
  const controls = primary.element().closest('[data-slot="form-row-control"]')!;
  const model = controls.querySelector('[aria-label="Text generation model"]')!;
  expect(
    Math.abs(model.getBoundingClientRect().top - primary.element().getBoundingClientRect().top),
  ).toBeLessThan(2);
  expect(
    controls.querySelector('[aria-label="Text generation model"] [data-provider-mark]'),
  ).toBeTruthy();
  await expect.element(primary).toHaveTextContent("High");
  await expect.element(fallback).toHaveTextContent("Max");
  await primary.click();
  await expect.element(page.getByRole("option", { name: "Off" })).toBeVisible();
  expect([...document.querySelectorAll('[role="option"]')].map((e) => e.textContent)).toEqual([
    "Model default",
    "Off",
    "High",
  ]);
  await page.getByRole("option", { name: "Off" }).click();
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    "textGenerationModelSelection",
    expect.objectContaining({ instanceId: a, id: slug }),
    "off",
  );
  await expect.element(primary).toHaveTextContent("High");
  await fallback.click();
  const fallbackMenu = page.getByRole("listbox").filter({
    has: page.getByRole("option", { name: "Max", exact: true }),
  });
  await fallbackMenu.getByRole("option", { name: "Model default", exact: true }).click();
  expect(changed).toHaveBeenLastCalledWith(
    "fallbackModelSelection",
    expect.objectContaining({ instanceId: b, id: slug }),
    null,
  );
  await screen.rerender(view(slug));
  await expect.element(primary).toHaveTextContent("Model default");
  await screen.rerender(view(slug, "max"));
  await expect.element(primary).toHaveTextContent("Unavailable");
  for (const model of ["demo/b", "custom", "missing"]) {
    await screen.rerender(view(model));
    await expect.element(primary).not.toBeInTheDocument();
    await expect.element(fallback).toHaveTextContent("Max");
  }
});
