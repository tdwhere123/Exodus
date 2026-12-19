import { expect, it } from "vite-plus/test";

import { render } from "../../../render";
import "~/index.css";
import "~/domains/conversation/timeline/timeline.css";
import "~/shell/workspaceAppearance.css";

it("preserves user bubble spacing inside the desktop workspace", async () => {
  await using screen = await render(
    <div data-ex-desktop="" data-exodus-shell="" style={{ width: 740 }}>
      <article data-slot="conversation-timeline-message" data-author="user">
        这是一条桌面消息，用于检查工作区样式是否保留气泡留白。
      </article>
    </div>,
  );
  const bubble = screen.container.querySelector<HTMLElement>("article")!;
  const style = getComputedStyle(bubble);
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  expect(parseFloat(style.paddingBlockStart)).toBeCloseTo(0.75 * rem, 1);
  expect(parseFloat(style.paddingInlineStart)).toBeCloseTo(1.15 * rem, 1);
  expect(style.maxInlineSize).toContain("100%");
  expect(style.maxInlineSize).toContain(`${44 * rem}px`);
});
