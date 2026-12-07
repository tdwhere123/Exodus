import { GTProvider, initializeGT } from "gt-react";
import { MotionConfig } from "motion/react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ExpandableSearch } from "~/ui/motion/ExpandableSearch";
import { render } from "../../render";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function SearchExample({ still = false }: { readonly still?: boolean }) {
  const [value, setValue] = useState("");
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <div style={{ width: 240 }}>
        <ExpandableSearch value={value} onValueChange={setValue} ariaLabel="Search" still={still} />
      </div>
    </GTProvider>
  );
}

it("reveals full-size glyphs while preserving focus and Escape behavior", async () => {
  await using screen = await render(<SearchExample />);
  await screen.getByRole("button", { name: "Search" }).click();
  const search = screen.getByRole("searchbox", { name: "Search" });
  await expect.element(search).toHaveFocus();

  const field = screen.container.querySelector<HTMLElement>(
    '[data-slot="expandable-search-field"]',
  )!;
  const icon = field.querySelector<SVGElement>('[data-slot="expandable-search-icon"] svg')!;
  for (let frame = 0; frame < 4; frame++) {
    expect(icon.getBoundingClientRect().width).toBeCloseTo(14);
    expect(getComputedStyle(field).transform).toBe("none");
    expect(getComputedStyle(field.parentElement!).transform).toBe("none");
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  await search.fill("thread");
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Search" })).toHaveFocus();
  await screen.getByRole("button", { name: "Search" }).click();
  await expect.element(search).toHaveValue("");
});

it("keeps the named clear action reachable and returns focus to the searchbox", async () => {
  await using screen = await render(<SearchExample still />);
  await screen.getByRole("button", { name: "Search" }).click();
  const search = screen.getByRole("searchbox", { name: "Search" });
  await expect.element(search).toHaveAttribute("placeholder", "Search");
  await search.fill("thread");
  const clear = screen.getByRole("button", { name: "Clear search" });
  await userEvent.keyboard("{Tab}");
  await expect.element(clear).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("");
  await expect.element(clear).not.toBeInTheDocument();
  await search.fill("new query");
  await clear.click();
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
});

it.each(["still", "reduced"] as const)(
  "shows the %s field without clipping or fading",
  async (mode) => {
    await using screen = await render(
      <MotionConfig reducedMotion={mode === "reduced" ? "always" : "never"}>
        <SearchExample still={mode === "still"} />
      </MotionConfig>,
    );
    await screen.getByRole("button", { name: "Search" }).click();
    const field = screen.container.querySelector<HTMLElement>(
      '[data-slot="expandable-search-field"]',
    )!;
    expect(getComputedStyle(field).clipPath).toBe("none");
    expect(getComputedStyle(field).opacity).toBe("1");
  },
);
