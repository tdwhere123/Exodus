import antigravityUrl from "./antigravity.png";
import { useId } from "react";

import { type CanonicalProviderMarkId, PROVIDER_MARK_SPECS } from "./providerMarkPaths";

export type ProviderMarkId = CanonicalProviderMarkId | "grok";

const OPENAI_O_SERIES_RE = /(?:^|[\s/_:-])(?:o1|o3|o4)(?:$|[\s/_.:-])/;
const META_VENDOR_RE = /(?:^|[\s/_:-])(?:meta|llama|codellama)(?:$|[\s/_.:0-9-])/;
const GLM_MODEL_RE = /(?:^|[\s/_:-])glm(?:$|[\s/_.:0-9-])/;
const ZAI_PROVIDER_RE = /(?:^|[\s/_:-])(?:zai|z\.ai|z-ai)(?:$|[\s/_.:-])/;
const AMAZON_NOVA_RE = /(?:^|[\s/_:-])nova(?:$|[\s/_.:-])/;
const PI_RUNTIME_RE = /(?:^|[\s/_:-])pi(?:$|[\s/_.:-])/;

export function normalizeProviderMarkId(id: ProviderMarkId): CanonicalProviderMarkId {
  return id === "grok" ? "xai" : id;
}

/**
 * Authentic official third-party vendor brand marks.
 * Colored vendors render their canonical brand palette; monochrome marks inherit `currentColor`.
 */
export function ProviderMark({
  id,
  size = 15,
  className,
  variant = "provider",
}: {
  readonly id: ProviderMarkId;
  readonly size?: number | undefined;
  readonly className?: string | undefined;
  readonly variant?: "provider" | "model" | undefined;
}) {
  const gradientPrefix = useId();
  const normalizedId = normalizeProviderMarkId(id);
  if (normalizedId === "google" && variant !== "model") {
    return (
      <img
        src={antigravityUrl}
        data-slot="provider-mark"
        data-provider-mark={normalizedId}
        alt=""
        aria-hidden="true"
        width={size}
        height={size}
        className={className}
      />
    );
  }
  const spec = PROVIDER_MARK_SPECS[normalizedId];

  return (
    <svg
      aria-hidden="true"
      data-slot="provider-mark"
      data-provider-mark={normalizedId}
      width={size}
      height={size}
      viewBox={spec.viewBox}
      fill={spec.defaultFill}
      className={className}
    >
      {spec.gradients ? (
        <defs>
          {spec.gradients.map((gradient) => (
            <linearGradient
              key={gradient.slot}
              id={`${gradientPrefix}-${gradient.slot}`}
              x1={gradient.x1}
              y1={gradient.y1}
              x2={gradient.x2}
              y2={gradient.y2}
              gradientUnits={gradient.gradientUnits}
            >
              {gradient.stops.map((stop) => (
                <stop
                  key={`${stop.offset ?? "start"}-${stop.stopColor ?? "none"}-${stop.stopOpacity ?? 1}`}
                  offset={stop.offset}
                  stopColor={stop.stopColor}
                  stopOpacity={stop.stopOpacity}
                />
              ))}
            </linearGradient>
          ))}
        </defs>
      ) : null}
      {spec.paths.map((path) => (
        <path
          key={path.d}
          d={path.d}
          fill={path.gradientSlot ? `url(#${gradientPrefix}-${path.gradientSlot})` : path.fill}
          fillOpacity={path.fillOpacity}
          fillRule={path.fillRule}
          clipRule={path.clipRule}
        />
      ))}
    </svg>
  );
}

/**
 * Resolves the canonical vendor brand mark from any model slug, display label, or provider ID.
 * Recognizes well-known model creator families first (even when routed through aggregators such
 * as OpenRouter, Ollama, or SiliconFlow), then falls back to provider/runtime marks.
 */
export function resolveProviderMarkId(
  input?: string | null | undefined,
  fallback: ProviderMarkId = "openai",
): ProviderMarkId {
  const raw = input?.trim().toLowerCase() ?? "";
  if (!raw) return fallback;
  if (raw === "pi" || raw.startsWith("pi/")) return "pi";
  if (raw === "custom" || raw === "custom-endpoint" || raw.includes("openai-compatible")) {
    return "custom";
  }

  // 1. Model creator / flagship families first (e.g. "openrouter/deepseek-v4.1-flash" -> "deepseek")
  if (raw.includes("deepseek")) return "deepseek";
  if (
    raw.includes("claude") ||
    raw.includes("anthropic") ||
    raw.includes("sonnet") ||
    raw.includes("opus") ||
    raw.includes("haiku")
  ) {
    return "anthropic";
  }
  if (
    raw.includes("gpt") ||
    raw.includes("openai") ||
    raw.includes("codex") ||
    OPENAI_O_SERIES_RE.test(raw)
  ) {
    return "openai";
  }
  if (raw.includes("gemini") || raw.includes("google") || raw.includes("gemma")) return "google";
  if (raw.includes("grok") || raw.includes("xai") || raw.includes("x-ai")) return "xai";
  if (
    raw.includes("qwen") ||
    raw.includes("qwq") ||
    raw.includes("dashscope") ||
    raw.includes("alibaba")
  ) {
    return "qwen";
  }
  if (raw.includes("kimi") || raw.includes("moonshot")) return "kimi";
  if (raw.includes("zhipu") || raw.includes("chatglm") || GLM_MODEL_RE.test(raw)) return "zhipu";
  if (ZAI_PROVIDER_RE.test(raw)) return "zai";
  if (raw.includes("minimax") || raw.includes("abab")) return "minimax";
  if (
    raw.includes("mistral") ||
    raw.includes("mixtral") ||
    raw.includes("codestral") ||
    raw.includes("pixtral") ||
    raw.includes("devstral") ||
    raw.includes("ministral")
  ) {
    return "mistral";
  }
  if (META_VENDOR_RE.test(raw)) return "meta";
  if (raw.includes("perplexity") || raw.includes("sonar")) return "perplexity";
  if (raw.includes("cohere") || raw.includes("command-r") || raw.includes("command-a")) {
    return "cohere";
  }
  if (raw.includes("doubao") || raw.includes("bytedance") || raw.includes("volcengine")) {
    return "doubao";
  }
  if (raw.includes("nvidia") || raw.includes("nemotron")) return "nvidia";

  // 2. Aggregators, local runtimes, and cloud inference providers
  if (raw.includes("openrouter")) return "openrouter";
  if (raw.includes("opencode")) return "opencode";
  if (raw.includes("github") || raw.includes("copilot")) return "github";
  if (raw.includes("ollama")) return "ollama";
  if (raw.includes("groq")) return "groq";
  if (raw.includes("cerebras")) return "cerebras";
  if (raw.includes("together")) return "together";
  if (raw.includes("fireworks")) return "fireworks";
  if (raw.includes("siliconflow") || raw.includes("siliconcloud")) return "siliconflow";
  if (raw.includes("lmstudio") || raw.includes("lm-studio") || raw.includes("lm studio")) {
    return "lmstudio";
  }
  if (raw.includes("vllm")) return "vllm";
  if (raw.includes("huggingface") || raw.includes("hugging face")) return "huggingface";
  if (raw.includes("bedrock") || raw.includes("amazon") || AMAZON_NOVA_RE.test(raw)) {
    return "bedrock";
  }
  if (raw.includes("azure")) return "azure";
  if (PI_RUNTIME_RE.test(raw)) return "pi";

  return fallback;
}
