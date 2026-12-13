import { T, useGT, useLocale, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, DownloadSimple } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { Button } from "~/ui/primitives/button";
import { buildUsageExportCsv, buildUsageExportJson } from "./connected/usageProjection";
import { SettingsGroup } from "./fields/SettingsFields";
import { BudgetEditor } from "./sections/UsageBudgetEditor";
import { UsagePreferencesSection } from "./fields/UsagePreferencesSection";
import { UsageTrend } from "./sections/MeasuredSparkline";
import {
  formatCountValue,
  formatTokenCount,
  UNKNOWN_METRIC,
  type SettingsSurfaceProps,
  type UsageBreakdownRow,
  type UsageBudgetReminder,
  type UsageSettingsData,
  type UsageWindowDays,
} from "./settingsTypes";
import "./settings.css";
import "./sections/usage.css";

const usd = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) || v < 0
    ? UNKNOWN_METRIC
    : v === 0
      ? "$0.00"
      : v < 0.01
        ? "<$0.01"
        : `$${v.toFixed(2)}`;
const EMPTY_USAGE: UsageSettingsData = {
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
function download(filename: string, contents: string, mime: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: mime }));
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  URL.revokeObjectURL(url);
}

const ActBtn = (p: React.ComponentProps<typeof Button>) => (
  <Button size="xs" variant="ghost-muted" {...p} />
);

function BudgetStops({ reminders }: { readonly reminders: ReadonlyArray<UsageBudgetReminder> }) {
  return (
    <InsetGroup>
      {reminders.map((r) => (
        <div
          key={r.id}
          className="min-w-0"
          data-slot="usage-budget-reminder"
          data-reminder-kind={r.kind}
          data-spent="unknown"
        >
          <FormRow
            label={r.kind === "exceeded" ? <T>Limit reached</T> : <T>Limit not confirmed</T>}
            description={r.detail}
            control={
              <span data-slot="settings-mono-value">
                {r.ceiling === null
                  ? UNKNOWN_METRIC
                  : r.limit === "tokens"
                    ? formatTokenCount(r.ceiling)
                    : usd(r.ceiling)}
              </span>
            }
          />
        </div>
      ))}
    </InsetGroup>
  );
}

type Metric = "tokens" | "costUsd" | "limits";

function Limits({
  usage,
  onRefresh,
}: {
  readonly usage: UsageSettingsData;
  readonly onRefresh: SettingsSurfaceProps["onRefreshProviderQuotas"];
}) {
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return (
    <FormSection
      title={<T>Provider quotas</T>}
      action={
        onRefresh && (
          <ActBtn onClick={onRefresh} disabled={usage.checkingProviderQuotas}>
            <T>Check quotas</T>
          </ActBtn>
        )
      }
      description={
        <T>Remaining allowance reported by each provider, independent of local budgets.</T>
      }
    >
      {usage.checkingProviderQuotas ? (
        <p role="status" data-slot="usage-data-status">
          <T>Checking quotas…</T>
        </p>
      ) : (
        usage.providerQuotas.length === 0 && (
          <p data-slot="usage-data-status">
            <T>No provider limits reported.</T>
          </p>
        )
      )}
      {!usage.checkingProviderQuotas &&
        usage.providerQuotas.map((q) => {
          const remaining =
            q.status === "measured" && q.usedPercent !== null ? 100 - q.usedPercent : null;
          return (
            <div key={q.id} data-quota-status={q.status}>
              <div data-quota-name="">
                <ProviderMark id={resolveProviderMarkId(q.label, "custom")} size={16} />
                {q.label}
              </div>
              {remaining === null ? (
                <p>
                  {q.status === "zero-cap" ? (
                    <T>Spend cap is $0</T>
                  ) : q.status === "no-cap" ? (
                    <T>No spend cap</T>
                  ) : q.status === "unsupported" ? (
                    <T>Quota checks not supported</T>
                  ) : q.status === "not-queried" ? (
                    <T>Not checked yet</T>
                  ) : q.status === "unavailable" ? (
                    <T>Quota check failed</T>
                  ) : (
                    <T>Not reported</T>
                  )}{" "}
                  {q.detail}
                </p>
              ) : (
                <div data-quota-row="">
                  <span>
                    <strong>
                      {remaining > 0 && remaining < 0.01 ? "<0.01" : Number(remaining.toFixed(2))}%
                    </strong>{" "}
                    <T>remaining</T>
                    {remaining === 0 && (
                      <>
                        {" "}
                        ·{" "}
                        <span>
                          <T>exhausted</T>
                        </span>
                      </>
                    )}
                  </span>
                  <div
                    data-quota-track=""
                    role="meter"
                    aria-label={q.label}
                    aria-valuenow={remaining}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div style={{ width: remaining + "%" }} />
                  </div>
                </div>
              )}
              {(q.checkedAt || q.resetsAt) && (
                <div data-quota-times="">
                  {q.checkedAt && (
                    <span>
                      <T>
                        Checked <Var>{date.format(new Date(q.checkedAt))}</Var>
                      </T>
                    </span>
                  )}
                  {q.resetsAt && (
                    <span>
                      <T>
                        Resets <Var>{date.format(new Date(q.resetsAt))}</Var>
                      </T>
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
    </FormSection>
  );
}

function UsageTable({
  usage,
  metric,
}: {
  usage: UsageSettingsData;
  metric: Exclude<Metric, "limits">;
}) {
  const gt = useGT();
  const [selectedGroup, setGroup] = useState<
    "byModel" | "byProvider" | "byBot" | "byRun" | "byAttempt" | "daily"
  >();
  const group =
    selectedGroup ?? (usage.byModel.length === 0 && usage.byBot.length > 0 ? "byBot" : "byModel");
  const total = metric === "tokens" ? usage.totalTokens : usage.estimatedCostUsd;
  const rows: readonly UsageBreakdownRow[] =
    group === "daily"
      ? usage.trend.map((d) => ({ ...d, records: null })).reverse()
      : [...usage[group]].sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1));
  const attributed = group === "byBot" || group === "byRun" || group === "byAttempt";
  const items = [
    { id: "byModel", label: <T>By model</T> },
    { id: "byProvider", label: <T>By provider</T> },
    { id: "daily", label: <T>Daily</T> },
    { id: "byBot", label: <T>By Bot</T> },
    { id: "byRun", label: <T>By run</T> },
    { id: "byAttempt", label: <T>By attempt</T> },
  ] as const;
  return (
    <section data-usage-table="">
      <header>
        <strong>
          <T>Usage details</T>
        </strong>
        <SegmentedControl<typeof group>
          ariaLabel={gt("Group usage")}
          items={items}
          value={group}
          onValueChange={setGroup}
        />
      </header>
      {attributed && !usage.botAttributionAvailable && usage.attributionStatus !== "loading" ? (
        <p>
          <T>
            Bot, run, and attempt attribution is unavailable. Missing records are not zero usage.
          </T>
        </p>
      ) : null}
      {rows.length ? (
        <table>
          <thead>
            <tr>
              <th>{items.find((i) => i.id === group)?.label}</th>
              {group !== "daily" && (
                <th>
                  <T>Records</T>
                </th>
              )}
              <th>
                <T>Cost</T>
              </th>
              <th>
                <T>Tokens</T>
              </th>
              <th>
                <T>Share</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const value = row[metric];
              const pct =
                total !== null && total > 0 && value !== null && !attributed
                  ? (value / total) * 100
                  : null;
              return (
                <tr key={row.id}>
                  <td>
                    <div>
                      {(group === "byModel" || group === "byProvider") && (
                        <ProviderMark
                          id={resolveProviderMarkId(row.label + " " + (row.detail ?? ""), "custom")}
                          size={14}
                        />
                      )}
                      <span>
                        {row.label}
                        {row.detail && <small>{row.detail}</small>}
                        {row.workerAttempt && (
                          <small>
                            <T>Worker attempt</T>
                          </small>
                        )}
                        {row.completeness === "partial" && (
                          <small>
                            <T>Partial</T>
                          </small>
                        )}
                      </span>
                    </div>
                  </td>
                  {group !== "daily" && (
                    <td>{row.records === null ? UNKNOWN_METRIC : formatCountValue(row.records)}</td>
                  )}
                  <td>{usd(row.costUsd)}</td>
                  <td>{formatTokenCount(row.tokens)}</td>
                  <td>{pct === null ? UNKNOWN_METRIC : pct.toFixed(1) + "%"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p>
          {group === "byModel" ? <T>No model usage recorded</T> : <T>No records in this group.</T>}
        </p>
      )}
    </section>
  );
}

export function UsageSettingsSection({
  usage: provided,
  onChangeUsageWindow,
  onRefreshUsage,
  onRefreshProviderQuotas,
  onRefreshUsageRates,
}: Pick<
  SettingsSurfaceProps,
  | "usage"
  | "onChangeUsageWindow"
  | "onRefreshUsage"
  | "onRefreshProviderQuotas"
  | "onRefreshUsageRates"
>) {
  const gt = useGT();
  const usage = provided ?? EMPTY_USAGE;
  const exportOff = usage.attributionStatus === "loading" || usage.isLoading === true;
  const [choice, setChoice] = useState<Metric>();
  const metric = choice ?? (usage.estimatedCostUsd === null ? "tokens" : "costUsd");
  const winItems: ReadonlyArray<SegmentedControlItem<`${UsageWindowDays}`>> = [
    { id: "7", label: <T>7d</T>, disabled: !onChangeUsageWindow },
    { id: "30", label: <T>30d</T>, disabled: !onChangeUsageWindow },
    { id: "90", label: <T>90d</T>, disabled: !onChangeUsageWindow },
  ];
  const pricingDesc: Record<UsageSettingsData["pricing"]["status"], ReactNode> = {
    fresh: (
      <T>
        Fresh catalog · <Var>{usage.pricing.knownModels ?? UNKNOWN_METRIC}</Var> models
      </T>
    ),
    cached: (
      <T>
        Cached catalog · <Var>{usage.pricing.knownModels ?? UNKNOWN_METRIC}</Var> models
      </T>
    ),
    unavailable: <T>Exchange rates are unavailable. Priced totals stay withheld.</T>,
    unknown: <T>Exchange rates have not been measured.</T>,
  };

  const parts = usage.tokenParts;
  const status =
    usage.completeness === "complete" ? (
      <T>Complete</T>
    ) : usage.completeness === "partial" ? (
      <T>Partial</T>
    ) : (
      <T>Unknown</T>
    );
  return (
    <div data-usage-view="">
      <header>
        <SegmentedControl<Metric>
          ariaLabel={gt("Usage metric")}
          value={metric}
          onValueChange={setChoice}
          items={[
            { id: "costUsd", label: <T>Cost</T> },
            { id: "tokens", label: <T>Tokens</T> },
            { id: "limits", label: <T>Limits</T> },
          ]}
        />
        {metric !== "limits" && (
          <SegmentedControl
            ariaLabel={gt("Usage timeframe")}
            items={winItems}
            value={`${usage.windowDays}` as `${UsageWindowDays}`}
            onValueChange={(v) => onChangeUsageWindow?.(Number(v) as UsageWindowDays)}
          />
        )}
      </header>
      {usage.budgets?.reminders.length ? <BudgetStops reminders={usage.budgets.reminders} /> : null}
      {metric === "limits" ? (
        <Limits usage={usage} onRefresh={onRefreshProviderQuotas} />
      ) : (
        <>
          <section data-usage-overview="" aria-label={gt("Usage summary")}>
            <div>
              <h2>
                {metric === "tokens"
                  ? formatTokenCount(usage.totalTokens)
                  : usd(usage.estimatedCostUsd)}
              </h2>
              <p>
                <span>
                  {metric === "tokens" ? (
                    <T>
                      Tokens (<Var>{usage.windowDays}</Var>d)
                    </T>
                  ) : (
                    <T>Estimated cost</T>
                  )}
                </span>{" "}
                · {status}
              </p>
              {[...usage.byProvider]
                .sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1))
                .map((row) => (
                  <div data-usage-provider="" key={row.id}>
                    <ProviderMark id={resolveProviderMarkId(row.label, "custom")} size={15} />
                    <span>{row.label}</span>
                    <strong>
                      {metric === "tokens" ? formatTokenCount(row.tokens) : usd(row.costUsd)}
                    </strong>
                  </div>
                ))}
            </div>
            <div data-usage-trend="">
              <strong>{metric === "tokens" ? <T>Daily tokens</T> : <T>Daily cost</T>}</strong>
              {usage.trend.some((d) => d[metric] !== null) ? (
                <UsageTrend
                  values={usage.trend.map((d) => d[metric])}
                  dates={usage.trend.map((d) => d.label)}
                  label={gt("Trend")}
                  format={metric === "tokens" ? formatTokenCount : usd}
                />
              ) : (
                <p>
                  <T>Trend unknown</T>
                </p>
              )}
            </div>
          </section>
          <dl data-usage-totals="">
            <div>
              <dt>
                <T>Recorded turns</T>
              </dt>
              <dd>
                {usage.totalRecords === null
                  ? UNKNOWN_METRIC
                  : formatCountValue(usage.totalRecords)}
              </dd>
            </div>
            <div>
              <dt>
                <T>Tokens</T>
              </dt>
              <dd>{formatTokenCount(usage.totalTokens)}</dd>
            </div>
            <div>
              <dt>
                <T>Cached input</T>
              </dt>
              <dd>{formatTokenCount(parts?.cached ?? null)}</dd>
            </div>
            <div>
              <dt>
                <T>Uncached input</T>
              </dt>
              <dd>{formatTokenCount(parts?.input ?? null)}</dd>
            </div>
            <div>
              <dt>
                <T>Cache writes</T>
              </dt>
              <dd>{formatTokenCount(parts?.cacheWrite ?? null)}</dd>
            </div>
            <div>
              <dt>
                <T>Output</T>
              </dt>
              <dd>{formatTokenCount(parts?.output ?? null)}</dd>
            </div>
          </dl>
          <div data-slot="usage-data-status" role="status">
            {(usage.isLoading || usage.attributionStatus === "loading") && (
              <p>
                <T>Usage details are loading. Existing rows may be incomplete.</T>
              </p>
            )}
            {usage.completeness !== "complete" && (
              <p>
                <T>Usage data is incomplete or unknown. Missing values are left blank.</T>
              </p>
            )}
          </div>
          <UsageTable usage={usage} metric={metric} />
          <div data-usage-actions="">
            {" "}
            {onRefreshUsage ? (
              <ActBtn onClick={onRefreshUsage}>
                <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                <T>Refresh</T>
              </ActBtn>
            ) : null}
            <ActBtn
              disabled={exportOff}
              onClick={() => download("exodus-usage.csv", buildUsageExportCsv(usage), "text/csv")}
            >
              <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              <T>Export CSV</T>
            </ActBtn>
            <ActBtn
              disabled={exportOff}
              onClick={() =>
                download("exodus-usage.json", buildUsageExportJson(usage), "application/json")
              }
            >
              <DownloadSimple size={13} weight="regular" aria-hidden="true" />
              <T>Export JSON</T>
            </ActBtn>
          </div>
        </>
      )}
      <details data-slot="usage-metric-category">
        <summary>
          <T>Budgets and spending limits</T>
        </summary>
        {usage.budgets ? (
          <BudgetEditor budgets={usage.budgets} />
        ) : (
          <FormSection title={<T>Budget controls</T>}>
            <p data-slot="usage-data-status" role="status">
              <T>Budget settings are not available. Existing limits are not changed.</T>
            </p>
          </FormSection>
        )}
      </details>
      {usage.preferences !== undefined && (
        <UsagePreferencesSection preferences={usage.preferences} models={usage.byModel} />
      )}
      {metric !== "limits" && (
        <details data-slot="usage-metric-category">
          <summary>
            <T>Pricing catalog</T>
          </summary>
          <SettingsGroup
            title={<T>Exchange rates</T>}
            action={
              onRefreshUsageRates ? (
                <ActBtn onClick={onRefreshUsageRates}>
                  <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                  <T>Refresh rates</T>
                </ActBtn>
              ) : undefined
            }
          >
            <FormRow
              label={<T>Pricing catalog</T>}
              description={pricingDesc[usage.pricing.status]}
            />
          </SettingsGroup>
        </details>
      )}
    </div>
  );
}
