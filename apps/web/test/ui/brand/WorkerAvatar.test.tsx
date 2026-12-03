import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { resolveProviderMarkId } from "~/ui/brand/ProviderMark";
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
  it("renders a frameless bare vendor mark by default", () => {
    const html = renderAvatar();
    expect(html).toContain('data-size="sm"');
    expect(html).toContain('width="15"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain("data-running");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('role="img"');

    const bareLabeled = renderAvatar({
      size: "xs",
      ariaLabel: "Worker",
      responsibleBotName: "Mira",
    });
    expect(bareLabeled).toContain('width="13"');
    expect(bareLabeled).toContain('role="img"');
    expect(bareLabeled).toContain('aria-description="Dispatched by Mira"');
    expect(bareLabeled).not.toContain("<img");
  });

  it.each([
    ["xs", 13],
    ["sm", 15],
    ["md", 16],
  ] as const)(
    "preserves the Worker identity with an optional Bot badge at %s",
    (size, expectedMarkSize) => {
      const html = renderAvatar({
        size,
        running: true,
        responsibleBotPortraitSrc: "/portrait.webp",
        responsibleBotName: "Jun",
        ariaLabel: "Indexing worker",
        className: "chip",
      });
      expect(html).toContain(`data-size="${size}"`);
      expect(html).toContain(`width="${expectedMarkSize}"`);
      expect(html).toContain('data-running="true"');
      expect(html).toContain('role="img"');
      expect(html).toContain('aria-label="Indexing worker"');
      expect(html).toContain('aria-description="Dispatched by Jun"');
      expect(html).toContain('class="chip"');
      expect(html).toContain("<svg");
      expect(html).toContain('data-slot="provider-mark"');
      expect(html).toContain('<img src="/portrait.webp" alt=""');
    },
  );

  it("maps invoked model strings to their official vendor ProviderMark", () => {
    expect(resolveProviderMarkId("anthropic/claude-sonnet-5-5")).toBe("anthropic");
    expect(resolveProviderMarkId("Claude Haiku")).toBe("anthropic");
    expect(resolveProviderMarkId("openai/gpt-6.2-astra")).toBe("openai");
    expect(resolveProviderMarkId("o3-mini")).toBe("openai");
    expect(resolveProviderMarkId("codex-mini")).toBe("openai");
    expect(resolveProviderMarkId("google/gemini-4-neon")).toBe("google");
    expect(resolveProviderMarkId("ollama/qwen3:14b")).toBe("ollama");
    expect(resolveProviderMarkId("deepseek-r1")).toBe("ollama");
    expect(resolveProviderMarkId("openrouter/deepseek-v4.1-flash")).toBe("openrouter");
    expect(resolveProviderMarkId("xai/grok-4.6")).toBe("xai");
    expect(resolveProviderMarkId("github/copilot-chat")).toBe("github");
    expect(resolveProviderMarkId(null)).toBe("openai");

    const claudeWorker = renderAvatar({ model: "anthropic/claude-sonnet-5-5" });
    expect(claudeWorker).toContain('data-provider="anthropic"');
    expect(claudeWorker).toContain('data-provider-mark="anthropic"');

    const gptWorker = renderAvatar({ model: "openai/gpt-6.2-astra" });
    expect(gptWorker).toContain('data-provider="openai"');
    expect(gptWorker).toContain('data-provider-mark="openai"');
  });
});
