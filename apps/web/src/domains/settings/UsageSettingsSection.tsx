import { T, useGT, Var } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  formatCountValue,
  formatTokenCount,
  formatUsdAmount,
  UNKNOWN_METRIC,
  type UsageBreakdownRow,
  type UsageCompletenessState,
  type UsageSettingsData,
  type UsageWindowDays,
} from "./settingsTypes";

export interface UsageSettingsSectionProps {
  readonly usage?: UsageSettingsData | undefined;
  readonly onChangeUsageWindow?: ((days: UsageWindowDays) => void) | undefined;
  readonly onRefreshUsage?: (() => void) | undefined;
}

const DEFAULT_USAGE: UsageSettingsData = {
  windowDays: 90,
  completeness: "unavailable",
  totalTokens: null,
  estimatedCostUsd: null,
  totalRecords: null,
  totalSessions: null,
  byModel: [],
  byProvider: [],
  byBot: [],
  botAttributionAvailable: false,
};

function renderCompletenessBadge(completeness: UsageCompletenessState) {
  switch (completeness) {
    case "complete":
      return (
        <Badge size="sm" variant="secondary">
          <T>Complete</T>
        </Badge>
      );
    case "partial":
      return (
        <Badge size="sm" variant="warning">
          <T>Partial</T>
        </Badge>
      );
    case "unknown":
    case "unavailable":
      return (
        <Badge size="sm" variant="secondary">
          <T>Unknown</T>
        </Badge>
      );
  }
}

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
        const turnsLabel = gt("{count} turns", { count: formatCountValue(row.records) });
        const metaParts = [row.detail, turnsLabel].filter(Boolean).join(" · ");
        return (
          <div key={row.id} data-slot="usage-breakdown-row">
            <div data-slot="usage-breakdown-header">
              <div data-slot="usage-breakdown-heading">
                <span data-slot="usage-breakdown-name">{row.label}</span>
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

export function UsageSettingsSection({
  usage: providedUsage,
  onChangeUsageWindow,
  onRefreshUsage,
}: UsageSettingsSectionProps) {
  const gt = useGT();
  const usage = providedUsage ?? DEFAULT_USAGE;

  const windowItems: ReadonlyArray<SegmentedControlItem<`${UsageWindowDays}`>> = [
    { id: "7", label: <T>7d</T>, disabled: !onChangeUsageWindow },
    { id: "30", label: <T>30d</T>, disabled: !onChangeUsageWindow },
    { id: "90", label: <T>90d</T>, disabled: !onChangeUsageWindow },
  ];

  return (
    <>
      <FormSection
        title={<T>Summary</T>}
        description={
          usage.completeness === "complete" ? (
            <T>
              Measured usage across the last <Var>{usage.windowDays}</Var> days.
            </T>
          ) : usage.completeness === "partial" ? (
            <T>Some runs in this window have incomplete usage data; totals stay withheld.</T>
          ) : (
            <T>Usage totals are unavailable or unknown for this window.</T>
          )
        }
        action={
          <div data-slot="usage-header-controls">
            <SegmentedControl
              ariaLabel={gt("Usage timeframe")}
              items={windowItems}
              value={`${usage.windowDays}` as `${UsageWindowDays}`}
              onValueChange={(value) => {
                const days = Number(value) as UsageWindowDays;
                onChangeUsageWindow?.(days);
              }}
            />
            {onRefreshUsage ? (
              <Button size="xs" variant="ghost-muted" onClick={onRefreshUsage}>
                <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                <T>Refresh</T>
              </Button>
            ) : null}
          </div>
        }
      >
        <div data-slot="usage-summary-strip" aria-label={gt("Usage summary")}>
          <div data-slot="usage-summary-card">
            <span data-slot="usage-summary-label">
              <T>Completeness</T>
            </span>
            <span data-slot="usage-summary-value">
              {renderCompletenessBadge(usage.completeness)}
            </span>
          </div>
          <div data-slot="usage-summary-card">
            <span data-slot="usage-summary-label">
              <T>
                Tokens (<Var>{usage.windowDays}</Var>d)
              </T>
            </span>
            <span data-slot="usage-summary-value">{formatTokenCount(usage.totalTokens)}</span>
          </div>
          <div data-slot="usage-summary-card">
            <span data-slot="usage-summary-label">
              <T>Estimated cost</T>
            </span>
            <span data-slot="usage-summary-value">{formatUsdAmount(usage.estimatedCostUsd)}</span>
          </div>
          <div data-slot="usage-summary-card">
            <span data-slot="usage-summary-label">
              <T>Recorded turns</T>
            </span>
            <span data-slot="usage-summary-value">
              {usage.totalRecords !== null ? formatCountValue(usage.totalRecords) : UNKNOWN_METRIC}
            </span>
          </div>
        </div>
      </FormSection>

      <FormSection title={<T>By model</T>}>
        <UsageBreakdownTable
          rows={usage.byModel}
          emptyTitle={<T>No model usage recorded</T>}
          emptyDescription={<T>Completed turns with reported token usage appear here.</T>}
        />
      </FormSection>

      <FormSection title={<T>By provider</T>}>
        <UsageBreakdownTable
          rows={usage.byProvider}
          emptyTitle={<T>No provider usage recorded</T>}
          emptyDescription={<T>Usage grouped by connected provider appears here.</T>}
        />
      </FormSection>

      <FormSection title={<T>By Bot</T>}>
        <UsageBreakdownTable
          rows={usage.byBot}
          emptyTitle={
            usage.botAttributionAvailable ? (
              <T>No Bot usage in this window</T>
            ) : (
              <T>Bot attribution unavailable</T>
            )
          }
          emptyDescription={
            usage.botAttributionAvailable ? (
              <T>Per-Bot token totals appear here once measured runs complete.</T>
            ) : (
              <T>
                This host currently reports provider and model totals without per-Bot breakdown.
              </T>
            )
          }
        />
      </FormSection>
    </>
  );
}
