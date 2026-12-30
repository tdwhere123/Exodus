import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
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
      expect(html).toContain('data-slot="portrait-stage"');
      expect(html).toContain('src="/portrait.webp"');
      expect(html).toContain('alt=""');
    },
  );

  it("keeps the projected Bot look in the badge beside the provider mark", () => {
    const portrait = getNeighborAvatarById("look1:clara:1211151")!.headshot.src;
    const html = renderAvatar({ responsibleBotPortraitSrc: portrait });
    expect(html).toContain('data-slot="provider-mark"');
    expect(html).toContain('data-slot="portrait-stage"');
    expect(html).toContain("width:8.5px;height:8.5px");
    expect(html).toContain('data-portrait-pack="painted-static"');
    expect(html).toContain('data-slot="painted-portrait-canvas"');
    expect(html).not.toContain('data-slot="portrait-turn"');
    expect(html).not.toContain("<video");
  });

  it("maps invoked model strings to their official vendor ProviderMark", () => {
    expect(resolveProviderMarkId("anthropic/claude-sonnet-5-5")).toBe("anthropic");
    expect(resolveProviderMarkId("Claude Haiku")).toBe("anthropic");
    expect(resolveProviderMarkId("openai/gpt-6.2-astra")).toBe("openai");
    expect(resolveProviderMarkId("o3-mini")).toBe("openai");
    expect(resolveProviderMarkId("codex-mini")).toBe("openai");
    expect(resolveProviderMarkId("google/gemini-4-neon")).toBe("google");
    expect(resolveProviderMarkId("deepseek-r1")).toBe("deepseek");
    expect(resolveProviderMarkId("deepseek/deepseek-reasoner")).toBe("deepseek");
    expect(resolveProviderMarkId("openrouter/deepseek-v4.1-flash")).toBe("deepseek");
    expect(resolveProviderMarkId("deepseek-r1-distill-qwen-14b")).toBe("deepseek");
    expect(resolveProviderMarkId("ollama/qwen3:14b")).toBe("qwen");
    expect(resolveProviderMarkId("ollama/llama3.3")).toBe("meta");
    expect(resolveProviderMarkId("ollama")).toBe("ollama");
    expect(resolveProviderMarkId("openrouter/auto")).toBe("openrouter");
    expect(resolveProviderMarkId("opencode-go")).toBe("opencode");
    expect(resolveProviderMarkId("opencode/kimi-k3")).toBe("kimi");
    expect(resolveProviderMarkId("xai/grok-4.6")).toBe("xai");
    expect(resolveProviderMarkId("github/copilot-chat")).toBe("github");
    expect(resolveProviderMarkId("mistral-large")).toBe("mistral");
    expect(resolveProviderMarkId("moonshotai/kimi-k2.5")).toBe("kimi");
    expect(resolveProviderMarkId("zai")).toBe("zai");
    expect(resolveProviderMarkId("zhipu/glm-4.5")).toBe("zhipu");
    expect(resolveProviderMarkId("minimax/MiniMax-M1")).toBe("minimax");
    expect(resolveProviderMarkId("groq")).toBe("groq");
    expect(resolveProviderMarkId("cerebras")).toBe("cerebras");
    expect(resolveProviderMarkId("together")).toBe("together");
    expect(resolveProviderMarkId("fireworks")).toBe("fireworks");
    expect(resolveProviderMarkId("siliconflow")).toBe("siliconflow");
    expect(resolveProviderMarkId("lm-studio")).toBe("lmstudio");
    expect(resolveProviderMarkId("vllm")).toBe("vllm");
    expect(resolveProviderMarkId("perplexity/sonar-pro")).toBe("perplexity");
    expect(resolveProviderMarkId("custom-endpoint Custom OpenAI-compatible endpoint")).toBe(
      "custom",
    );
    expect(resolveProviderMarkId("default Pi default")).toBe("pi");
    expect(resolveProviderMarkId(null)).toBe("openai");

    const claudeWorker = renderAvatar({ model: "anthropic/claude-sonnet-5-5" });
    expect(claudeWorker).toContain('data-provider="anthropic"');
    expect(claudeWorker).toContain('data-provider-mark="anthropic"');

    const gptWorker = renderAvatar({ model: "openai/gpt-6.2-astra" });
    expect(gptWorker).toContain('data-provider="openai"');
    expect(gptWorker).toContain('data-provider-mark="openai"');

    const deepseekWorker = renderAvatar({ model: "deepseek/deepseek-reasoner" });
    expect(deepseekWorker).toContain('data-provider="deepseek"');
    expect(deepseekWorker).toContain('data-provider-mark="deepseek"');
    expect(deepseekWorker).toContain('fill="#4D6BFE"');

    const customWorker = renderAvatar({ providerMarkId: "custom" });
    expect(customWorker).toContain('data-provider="custom"');
    expect(customWorker).toContain('data-provider-mark="custom"');
  });
});
