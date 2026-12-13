import type {
  ServerSettings,
  ServerSettingsPatch,
  UsageModelPriceOverride,
} from "@exodus/contracts/host";
import { resolveModelAliases } from "@exodus/shared/usageMerge";

type Fields = "usageHistoryRetentionDays" | "usageModelAliases" | "usagePriceOverrides";
export type UsagePreferencesPatch = Pick<ServerSettingsPatch, Fields>;
export type UsagePreferences = Pick<ServerSettings, Fields> & {
  readonly update?: (patch: UsagePreferencesPatch) => void;
};

export function mapUsagePreferences(
  settings: ServerSettings | null,
  update: UsagePreferences["update"],
): UsagePreferences | null {
  if (!settings) return null;
  const { usageHistoryRetentionDays, usageModelAliases, usagePriceOverrides } = settings;
  return {
    usageHistoryRetentionDays,
    usageModelAliases,
    usagePriceOverrides,
    ...(update ? { update } : {}),
  };
}

/** Use the same terminal as the Host, including chains entering an existing cycle. */
export function usageAliasDestination(
  aliases: UsagePreferences["usageModelAliases"],
  source: string,
  target: string,
): string | undefined {
  if (!source.trim() || !target.trim()) return undefined;
  return resolveModelAliases({ ...aliases, [source.trim()]: target.trim() }).get(source.trim());
}

export interface UsagePriceDraft {
  readonly input: string;
  readonly output: string;
  readonly cacheRead: string;
  readonly cacheWrite: string;
}

export function usagePriceDraft(price?: UsageModelPriceOverride): UsagePriceDraft {
  return {
    input: price?.inputCostPerMillionTokens.toString() ?? "",
    output: price?.outputCostPerMillionTokens.toString() ?? "",
    cacheRead: price?.cacheReadCostPerMillionTokens?.toString() ?? "",
    cacheWrite: price?.cacheWriteCostPerMillionTokens?.toString() ?? "",
  };
}

function priceNumber(text: string) {
  const raw = text.trim();
  if (!raw) return undefined;
  if (!/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Blank cache prices inherit input pricing; an explicit 0 means free. */
export function parseUsagePrice(draft: UsagePriceDraft): UsageModelPriceOverride | null {
  const input = priceNumber(draft.input);
  const output = priceNumber(draft.output);
  const read = priceNumber(draft.cacheRead);
  const write = priceNumber(draft.cacheWrite);
  if (input == null || output == null || read === null || write === null) return null;
  return {
    inputCostPerMillionTokens: input,
    outputCostPerMillionTokens: output,
    ...(read !== undefined ? { cacheReadCostPerMillionTokens: read } : {}),
    ...(write !== undefined ? { cacheWriteCostPerMillionTokens: write } : {}),
  };
}
