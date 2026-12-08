import { T, useGT } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Badge } from "~/ui/primitives/badge";
import {
  formatCountValue,
  formatTokenCount,
  formatUsdAmount,
  type UsageBreakdownRow,
  type UsageSettingsData,
} from "../settingsTypes";

function UsageBreakdownTable({
  rows,
  emptyTitle,
  emptyDescription,
}: {
  readonly rows: ReadonlyArray<UsageBreakdownRow>;
  readonly emptyTitle: React.ReactNode;
  readonly emptyDescription: React.ReactNode;
}) {
  const gt = useGT();

  if (rows.length === 0) {
    return (
      <InsetGroup>
        <FormRow label={emptyTitle} description={emptyDescription} />
      </InsetGroup>
    );
  }

  const maxTokens = rows.reduce(
    (max, row) => (row.tokens !== null && row.tokens > max ? row.tokens : max),
    0,
  );

  return (
    <InsetGroup>
      {rows.map((row) => {
        const ratio =
          row.tokens !== null && maxTokens > 0
            ? Math.max(4, Math.min(100, Math.round((row.tokens / maxTokens) * 100)))
            : 0;
        const turnsLabel =
          row.records === null
            ? gt("Turns unknown")
            : gt("{count} turns", { count: formatCountValue(row.records) });
        const metaParts = [row.detail, row.workerAttempt ? gt("Worker attempt") : null, turnsLabel]
          .filter(Boolean)
          .join(" · ");
        return (
          <div key={row.id} data-slot="usage-breakdown-row">
            <div data-slot="usage-breakdown-header">
              <div data-slot="usage-breakdown-heading">
                <span data-slot="usage-breakdown-name">{row.label}</span>
                {row.completeness === "partial" || row.completeness === "unknown" ? (
                  <Badge
                    size="sm"
                    variant={row.completeness === "partial" ? "warning" : "secondary"}
                  >
                    {row.completeness === "partial" ? <T>Partial</T> : <T>Unknown</T>}
                  </Badge>
                ) : null}
                {metaParts ? <span data-slot="usage-breakdown-meta">{metaParts}</span> : null}
              </div>
              <div data-slot="usage-breakdown-values">
                <span data-slot="usage-breakdown-tokens">{formatTokenCount(row.tokens)}</span>
                <span data-slot="usage-breakdown-cost">{formatUsdAmount(row.costUsd)}</span>
              </div>
            </div>
            <div data-slot="usage-bar-track" aria-hidden="true">
              <div data-slot="usage-bar-fill" style={{ width: `${ratio}%` }} />
            </div>
          </div>
        );
      })}
    </InsetGroup>
  );
}

function UsageBreakdownCount({ count }: { readonly count: number }) {
  // Without rows, the expanded state explains whether this scope is loading, empty, or unknown.
  return count > 0 ? <span data-slot="usage-metric-count">{formatCountValue(count)}</span> : null;
}

export function UsageDetailsSection({ usage }: { readonly usage: UsageSettingsData }) {
  return (
    <FormSection
      title={<T>Usage details</T>}
      description={
        <T>
          Expand a category to inspect the recorded rows. Counts are records, not a measure of
          completeness.
        </T>
      }
    >
      <div data-slot="usage-data-status" role="status">
        {usage.isLoading || usage.attributionStatus === "loading" ? (
          <p>
            <T>Usage details are loading. Existing rows may be incomplete.</T>
          </p>
        ) : null}
        {usage.attributionStatus !== "loading" &&
        (usage.attributionStatus === "unavailable" || !usage.botAttributionAvailable) ? (
          <p>
            <T>
              Bot, run, and attempt attribution is unavailable. Missing records are not zero usage.
            </T>
          </p>
        ) : null}
        {usage.completeness !== "complete" ? (
          <p>
            <T>Usage data is incomplete or unknown. Expand a category for the available records.</T>
          </p>
        ) : null}
      </div>
      <div data-slot="usage-metric-categories">
        <details data-slot="usage-metric-category">
          <summary>
            <span>
              <T>By model</T>
            </span>
            <UsageBreakdownCount count={usage.byModel.length} />
          </summary>
          <UsageBreakdownTable
            rows={usage.byModel}
            emptyTitle={<T>No model usage recorded</T>}
            emptyDescription={<T>Completed turns with reported token usage appear here.</T>}
          />
        </details>

        <details data-slot="usage-metric-category">
          <summary>
            <span>
              <T>By provider</T>
            </span>
            <UsageBreakdownCount count={usage.byProvider.length} />
          </summary>
          <UsageBreakdownTable
            rows={usage.byProvider}
            emptyTitle={<T>No provider usage recorded</T>}
            emptyDescription={<T>Usage grouped by connected provider appears here.</T>}
          />
        </details>

        <details data-slot="usage-metric-category">
          <summary>
            <span>
              <T>By Bot</T>
            </span>
            <UsageBreakdownCount count={usage.byBot.length} />
          </summary>
          <UsageBreakdownTable
            rows={usage.byBot}
            emptyTitle={
              usage.attributionStatus === "loading" ? (
                <T>Loading Bot attribution</T>
              ) : usage.botAttributionAvailable ? (
                <T>No Bot usage recorded</T>
              ) : (
                <T>Bot attribution unavailable</T>
              )
            }
            emptyDescription={
              usage.botAttributionAvailable ? (
                <T>
                  Per-Bot token totals appear here once measured runs complete. Cost stays unknown
                  until a price is reported.
                </T>
              ) : (
                <T>
                  This host currently reports provider and model totals without per-Bot breakdown.
                </T>
              )
            }
          />
        </details>

        <details data-slot="usage-metric-category">
          <summary>
            <span>
              <T>By run</T>
            </span>
            <UsageBreakdownCount count={usage.byRun.length} />
          </summary>
          <UsageBreakdownTable
            rows={usage.byRun}
            emptyTitle={
              usage.botAttributionAvailable ? (
                <T>No run usage recorded</T>
              ) : (
                <T>Run attribution unavailable</T>
              )
            }
            emptyDescription={
              <T>Each run keeps its own token total. Unknown runs are not shown as zero.</T>
            }
          />
        </details>

        <details data-slot="usage-metric-category">
          <summary>
            <span>
              <T>By attempt</T>
            </span>
            <UsageBreakdownCount count={usage.byAttempt.length} />
          </summary>
          <UsageBreakdownTable
            rows={usage.byAttempt}
            emptyTitle={
              usage.botAttributionAvailable ? (
                <T>No worker attempt usage recorded</T>
              ) : (
                <T>Attempt attribution unavailable</T>
              )
            }
            emptyDescription={<T>Worker attempts are listed separately from the Bot's own runs.</T>}
          />
        </details>
      </div>
    </FormSection>
  );
}
