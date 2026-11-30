import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { WorkerAvatar, type WorkerAvatarProps } from "~/ui/brand/WorkerAvatar";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function renderAvatar(props: WorkerAvatarProps = {}) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <WorkerAvatar {...props} />
    </GTProvider>,
  );
}

describe("WorkerAvatar", () => {
  it("renders a decorative neutral plate by default", () => {
    const html = renderAvatar();
    expect(html).toContain('data-size="sm"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("data-running");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('role="img"');
  });

  it.each(["xs", "sm", "md"] as const)(
    "preserves the Worker identity with a Bot badge at %s",
    (size) => {
      const html = renderAvatar({
        size,
        running: true,
        responsibleBotPortraitSrc: "/portrait.webp",
        responsibleBotName: "Jun",
        ariaLabel: "Indexing worker",
        className: "chip",
      });
      expect(html).toContain(`data-size="${size}"`);
      expect(html).toContain('data-running="true"');
      expect(html).toContain('role="img"');
      expect(html).toContain('aria-label="Indexing worker"');
      expect(html).toContain('aria-description="Dispatched by Jun"');
      expect(html).toContain('class="chip"');
      expect(html).toContain("<svg");
      expect(html).toContain('<img src="/portrait.webp" alt=""');
    },
  );
});
