import { expect, it, vi } from "vite-plus/test";

import "~/domains/interaction/composer/composer.css";
import { render } from "../../../render";

it("keeps floating conversation options clickable over the input surface", async () => {
  const switchConversation = vi.fn();
  await using screen = await render(
    <div data-slot="floating-composer-layer">
      <section
        data-slot="floating-composer"
        data-composer-placement="float"
        style={{ left: 40, top: 64, width: 420 }}
      >
        <header data-slot="floating-composer-header">
          <span>Current conversation</span>
          <ul data-slot="floating-composer-targets" role="listbox" aria-label="Conversations">
            <li>
              <button type="button" role="option" aria-selected="true">
                Current conversation
              </button>
            </li>
            <li>
              <button
                type="button"
                role="option"
                aria-selected="false"
                onClick={switchConversation}
              >
                Second conversation
              </button>
            </li>
          </ul>
        </header>
        <div data-composer-placement="float">
          <textarea
            data-slot="composer-input"
            aria-label="Message composer"
            style={{ position: "relative", zIndex: 2, minHeight: 110 }}
          />
        </div>
      </section>
    </div>,
    { router: false },
  );

  const option = screen.getByRole("option", { name: "Second conversation" });
  await expect.element(option).toBeVisible();
  const hit = option.element().getBoundingClientRect();
  const input = screen.getByRole("textbox", { name: "Message composer" }).element();
  expect(hit.y + hit.height / 2).toBeGreaterThan(input.getBoundingClientRect().top);
  expect(hit.y + hit.height / 2).toBeLessThan(input.getBoundingClientRect().bottom);
  expect(
    option
      .element()
      .contains(document.elementFromPoint(hit.x + hit.width / 2, hit.y + hit.height / 2)),
  ).toBe(true);
  await option.click();
  expect(switchConversation).toHaveBeenCalledTimes(1);
});
