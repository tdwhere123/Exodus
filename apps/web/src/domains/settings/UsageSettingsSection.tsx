import { T, useGT, Var } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, DownloadSimple } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { MeasuredSparkline } from "./sections/MeasuredSparkline";
import {
  buildUsageExportCsv,
  buildUsageExportJson,
} from "./connected/usageProjection";
import {
  formatCountValue,
  formatTokenCount,
  formatUsdAmount,
  UNKNOWN_METRIC,
  type UsageBreakdownRow,
  type UsageCompletenessState,
  type UsageProviderQuota,
  type UsageSettingsData,
  type UsageTrendPoint,
  type UsageWindowDays,
} from "./settingsTypes";

export interface UsageSettingsSectionProps {
  readonly usage?: UsageSettingsData | undefined;
  readonly onChangeUsageWindow?: ((days: UsageWindowDays) => void) | undefined;
  readonly onRefreshUsage?: (() => void) | undefined;
  readonly onRefreshUsageRates?: (() => void) | undefined;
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
  byRun: [],
  byAttempt: [],
  trend: [],
  providerQuotas: [],
  pricing: { status: "unknown", source: null, fetchedAt: null, knownModels: null },
  botAttributionAvailable: false,
  attributionStatus: "idle",
};

function downloadText(filename: string, contents: string, mime: string) {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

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
                  <Badge size="sm" variant={row.completeness === "partial" ? "warning" : "secondary"}>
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

function quotaValue(quota: UsageProviderQuota) {
  if (quota.status === "measured" && quota.usedPercent !== null) {
    return `${Math.round(quota.usedPercent)}%`;
  }
  if (quota.status === "zero-cap") return <T>Spend cap is $0</T>;
  if (quota.status === "unavailable") return <T>Unavailable</T>;
  return UNKNOWN_METRIC;
}

function UsageTrend({ points }: { readonly points: ReadonlyArray<UsageTrendPoint> }) {
  const gt = useGT();
  const measured = points.some((point) => point.tokens !== null);
  if (!measured) {
    return (
      <div data-slot="usage-trend-unknown">
        <InsetGroup>
          <FormRow
            label={<T>Trend unknown</T>}
            description={<T>Days without a complete sample are left blank, not drawn as zero.</T>}
          />
        </InsetGroup>
      </div>
    );
  }
  return (
    <div data-slot="usage-trend" data-measured={points.filter((point) => point.tokens !== null).length}>
      <MeasuredSparkline values={points.map((point) => point.tokens)} label={gt("Token trend")} />
    </div>
  );
}

export function UsageSettingsSection({
  usage: providedUsage,
  onChangeUsageWindow,
  onRefreshUsage,
  onRefreshUsageRates,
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
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                downloadText("exodus-usage.csv", buildUsageExportCsv(usage), "text/csv")
              }
            >
              <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              <T>Export CSV</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() =>
                downloadText(
                  "exodus-usage.json",
                  buildUsageExportJson(usage),
                  "application/json",
                )
              }
            >
              <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              <T>Export JSON</T>
            </Button>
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

      <FormSection
        title={<T>Exchange rates</T>}
        action={
          onRefreshUsageRates ? (
            <Button size="xs" variant="ghost-muted" onClick={onRefreshUsageRates}>
              <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Refresh rates</T>
            </Button>
          ) : undefined
        }
      >
        <InsetGroup>
          <FormRow
            label={<T>Pricing catalog</T>}
            description={
              usage.pricing.status === "fresh" ? (
                <T>
                  Fresh catalog · <Var>{usage.pricing.knownModels ?? UNKNOWN_METRIC}</Var> models
                </T>
              ) : usage.pricing.status === "cached" ? (
                <T>
                  Cached catalog · <Var>{usage.pricing.knownModels ?? UNKNOWN_METRIC}</Var> models
                </T>
              ) : usage.pricing.status === "unavailable" ? (
                <T>Exchange rates are unavailable. Priced totals stay withheld.</T>
              ) : (
                <T>Exchange rates have not been measured.</T>
              )
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>Trend</T>}>
        <UsageTrend points={usage.trend} />
      </FormSection>

      <FormSection title={<T>Provider quotas</T>}>
        {usage.providerQuotas.length === 0 ? (
          <InsetGroup>
            <FormRow
              label={<T>Quota unknown</T>}
              description={<T>No provider reported a rate limit or quota for this host.</T>}
            />
          </InsetGroup>
        ) : (
          <InsetGroup>
            {usage.providerQuotas.map((quota) => {
              const width =
                quota.status === "measured" && quota.usedPercent !== null
                  ? Math.max(0, Math.min(100, quota.usedPercent))
                  : 0;
              return (
                <div key={quota.id} data-slot="usage-quota" data-quota-status={quota.status}>
                  <div data-slot="usage-breakdown-header">
                    <span data-slot="usage-breakdown-name">{quota.label}</span>
                    <span data-slot="usage-breakdown-cost">{quotaValue(quota)}</span>
                  </div>
                  {quota.status === "measured" ? (
                    <div data-slot="usage-bar-track" aria-hidden="true">
                      <div data-slot="usage-bar-fill" style={{ width: `${width}%` }} />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </InsetGroup>
        )}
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
              <T>Per-Bot token totals appear here once measured runs complete. Cost stays unknown until a price is reported.</T>
            ) : (
              <T>
                This host currently reports provider and model totals without per-Bot breakdown.
              </T>
            )
          }
        />
      </FormSection>

      <FormSection title={<T>By run</T>}>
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
      </FormSection>

      <FormSection title={<T>By attempt</T>}>
        <UsageBreakdownTable
          rows={usage.byAttempt}
          emptyTitle={
            usage.botAttributionAvailable ? (
              <T>No worker attempt usage recorded</T>
            ) : (
              <T>Attempt attribution unavailable</T>
            )
          }
          emptyDescription={
            <T>Worker attempts are listed separately from the Bot's own runs.</T>
          }
        />
      </FormSection>
    </>
  );
}
