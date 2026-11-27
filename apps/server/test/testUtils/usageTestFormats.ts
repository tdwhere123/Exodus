import type { UsageProviderKind } from "@exodus/contracts/execution";
import type { TranscriptUsageFormat } from "@exodus/provider-core/server/usage";
import { piUsageFormat } from "@exodus/provider-pi/server/usage";

export const TEST_FORMATS: Record<"pi", TranscriptUsageFormat<unknown>> = {
  pi: piUsageFormat,
};

export const TEST_FORMAT_MAP = new Map<UsageProviderKind, TranscriptUsageFormat<unknown>>(
  Object.entries(TEST_FORMATS) as Array<[UsageProviderKind, TranscriptUsageFormat<unknown>]>,
);
