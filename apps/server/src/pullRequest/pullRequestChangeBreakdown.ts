import type { PullRequestChangeBreakdown } from "@exodus/contracts/workspace";
import { summarizeChangedFiles } from "@exodus/shared/changedFileKind";
import type { ProviderFileStats } from "@exodus/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
