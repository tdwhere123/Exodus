import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../render";
import "~/index.css";
import "~/domains/conversation/timeline/timeline.css";
import "~/shell/workspaceAppearance.css";

import { page } from "vite-plus/test/browser";
import * as Schema from "effect/Schema";
import { BotId, EnvironmentId, RequestId } from "@exodus/contracts/protocol/identity";
import { TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { applyPalettePreferences, getAppearanceRuntimeSnapshot } from "~/appearance/themeRuntime";
import { BotBatchCreateCard } from "~/domains/relations/onboarding/BotBatchCreateCard";
import { renderTimelineRichContent } from "~/domains/conversation/rich-content/timelineRichContent";
import { registerDefaultRichContent } from "~/domains/conversation/rich-content/registerDefaultRichContent";
import { createRichContentRegistry } from "~/domains/conversation/rich-content/registry/richContentRegistry";
import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import { timelineItem, firstBinding } from "./timeline.test-fixtures";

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

it("separates Bot-created products from the initiating user bubble without rerendering stable receipts", async () => {
  const registry = registerDefaultRichContent(createRichContentRegistry());
  registry.registerL1Card({
    kind: "bot_batch_create_result",
    validate: Schema.is(TimelineBotBatchResultCard),
    render: ({ card }) => <BotBatchCreateCard card={card} onOpenBot={vi.fn()} />,
  });
  const botId = BotId.make("fixture-helper");
  const card: TimelineBotBatchResultCard = {
    kind: "bot_batch_create_result",
    batchRequestId: RequestId.make("fixture-batch"),
    status: "succeeded",
    canRetryFailed: false,
    succeededCount: 1,
    failedCount: 0,
    items: [
      {
        itemKey: "helper",
        name: "Research helper",
        status: "succeeded",
        botId,
        reusedExisting: false,
        bot: { avatar: "ada" },
      },
    ],
  };
  const item = {
    ...timelineItem("create-helper", 0, firstBinding, {
      type: "user_message",
      text: "Please make a research helper.",
    }),
    botBatchResults: [card],
  };
  const environmentId = EnvironmentId.make("material-fixture");
  const renderProduct = vi.fn((row: TimelineWindowItem) =>
    renderTimelineRichContent({ row, environmentId, registry }),
  );
  const onOpenAnchor = vi.fn();
  const scene = (highlighted = false) => (
    <div data-ex-desktop="" data-exodus-shell="" style={{ width: 740, margin: "24px auto" }}>
      <div data-slot="conversation-timeline-row">
        <TimelineRow
          row={{ kind: "item", key: "create-helper", item }}
          environmentId={environmentId}
          visible
          highlighted={highlighted}
          onOpenAnchor={onOpenAnchor}
          renderRichContentSlot={renderProduct}
        />
      </div>
    </div>
  );
  await using screen = await render(scene());
  await expect.element(screen.getByText("Research helper", { exact: true })).toBeVisible();
  const bubble = screen.container.querySelector<HTMLElement>('[data-author="user"]')!;
  const product = screen.container.querySelector<HTMLElement>('[data-slot="batch-create-card"]')!;
  expect(
    product.getBoundingClientRect().top - bubble.getBoundingClientRect().bottom,
  ).toBeGreaterThanOrEqual(11);
  expect(product.closest('[data-slot="timeline-product-flow"]')).not.toBeNull();
  const callsBefore = renderProduct.mock.calls.length;
  await screen.rerender(scene(true));
  expect(renderProduct.mock.calls.length).toBe(callsBefore);
  expect(screen.container.querySelectorAll('[data-slot="batch-create-card"]')).toHaveLength(1);
  const previous = getAppearanceRuntimeSnapshot();
  const storage = new Map<string, string>();
  const memory: Storage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => {
      storage.set(key, value);
    },
    removeItem: (key) => {
      storage.delete(key);
    },
    clear: () => storage.clear(),
    key: (index) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size;
    },
  };
  try {
    const colors: string[] = [];
    for (const theme of ["mist", "wisteria"] as const) {
      applyPalettePreferences(
        { mode: "light", choices: { light: theme, dark: "ocean" }, custom: [] },
        { storage: memory },
      );
      const color = getComputedStyle(product).backgroundColor;
      expect(color).not.toBe("rgba(0, 0, 0, 0)");
      colors.push(color);
      if (import.meta.env.VITE_EXODUS_MATERIAL_CAPTURE === "1") {
        await page.viewport(900, 650);
        await page.screenshot({
          path: ".workbench-previews/bot-card-spacing-" + theme + ".png",
          animations: "disabled",
        });
      }
    }
    expect(new Set(colors).size).toBe(2);
  } finally {
    applyPalettePreferences(previous.palettes, { storage: memory });
  }
});
