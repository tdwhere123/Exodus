import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../render";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("opens Bot settings from the gear and routes mounted project permissions independently", async () => {
  const settings = vi.fn();
  const permissions = vi.fn();
  const files = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CompanionCard
        bot={{
          id: "lin",
          displayName: "Lin",
          contextUsage: null,
          project: { id: "books", name: "Books" },
          skills: [],
          persona: null,
          runningWorkers: [],
        }}
        modelInComposer
        onManageBot={settings}
        onChooseProject={vi.fn()}
        onBindProject={permissions}
        onSelectProject={files}
      />
    </GTProvider>,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: "Configure Lin" }));
  expect(settings).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Books" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Project permissions/ }));
  expect(permissions).toHaveBeenCalledTimes(1);
  expect(files).not.toHaveBeenCalled();
});
