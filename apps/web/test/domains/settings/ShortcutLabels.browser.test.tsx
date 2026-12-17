import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { KeyboardShortcutsSection } from "~/domains/settings/fields/KeyboardShortcutsSection";
import zh from "~/i18n/translations/zh.json";
import { render } from "../../render";
import "~/index.css";
initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
});

it.each(["en", "zh"])(
  "shows human shortcut labels and preserves editable IDs in %s",
  async (locale) => {
    await page.viewport(460, 760);
    const save = vi.fn();
    await using screen = await render(
      <GTProvider locale={locale} translations={{ en: {}, zh }}>
        <div data-exodus-shell="" data-exodus-theme="ember" style={{ width: 420, padding: 16 }}>
          <KeyboardShortcutsSection
            keybindings={[
              { id: "sidebar", command: "sidebar.toggle", key: "mod+b", source: "default" },
              { id: "thread", command: "thread.jump.3", key: "mod+3", source: "default" },
              {
                id: "unknown",
                command: "future.action",
                key: "alt+k",
                when: "composerFocus",
                source: "custom",
              },
            ]}
            onUpsertKeybinding={save}
          />
        </div>
      </GTProvider>,
      { router: false },
    );
    const expected = locale === "zh" ? "显示或隐藏侧栏" : "Show or hide sidebar";
    await expect.element(screen.getByText(expected, { exact: true })).toBeVisible();
    await expect
      .element(
        screen.getByText(locale === "zh" ? "跳转到第 3 个对话" : "Go to conversation 3", {
          exact: true,
        }),
      )
      .toBeVisible();
    const items = screen.container.querySelectorAll<HTMLElement>(
      '[data-slot="settings-shortcut-item"]',
    );
    for (const item of items) expect(item.querySelector("details")).toBeNull();
    await expect
      .element(
        screen.getByText(locale === "zh" ? "对话输入框内" : "In the composer", { exact: true }),
      )
      .toBeVisible();
    const input = items[0]!.querySelector("input")!;
    await screen
      .getByRole("textbox", { name: input.getAttribute("aria-label")! })
      .fill("mod+shift+b");
    await screen
      .getByRole("button", { name: locale === "zh" ? "保存" : "Save", exact: true })
      .first()
      .click();
    expect(save).toHaveBeenCalledWith({
      key: "mod+shift+b",
      command: "sidebar.toggle",
      replace: { key: "mod+b", command: "sidebar.toggle" },
    });
    await expect.element(screen.getByText("sidebar.toggle", { exact: true })).toBeVisible();
    const search = screen.getByRole("searchbox");
    await search.fill("mod+3");
    expect(screen.container.querySelectorAll('[data-slot="settings-shortcut-item"]')).toHaveLength(
      1,
    );
    await search.fill(expected);
    await expect.element(screen.getByText(expected, { exact: true })).toBeVisible();
  },
);
