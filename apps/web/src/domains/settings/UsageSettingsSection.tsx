import { T, useGT, useLocale, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, DownloadSimple } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { Button } from "~/ui/primitives/button";
import { buildUsageExportCsv, buildUsageExportJson } from "./connected/usageProjection";
import { SettingsGroup, settingsPage, SettingsPager } from "./fields/SettingsFields";
import { BudgetEditor } from "./sections/UsageBudgetEditor";
import { UsagePreferencesSection } from "./fields/UsagePreferencesSection";
import { BotUsageTrend, UsageTrend } from "./sections/MeasuredSparkline";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import {
  formatCountValue,
  formatTokenCount,
  UNKNOWN_METRIC,
  type UsageBreakdownRow,
  type UsageBudgetReminder,
  type UsageProviderQuota,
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

type Metric = "tokens" | "costUsd" | "limits" | "bots";

function Limits({
  usage,
  onRefresh,
}: {
  readonly usage: UsageSettingsData;
  readonly onRefresh: SettingsSurfaceProps["onRefreshProviderQuotas"];
}) {
  const locale = useLocale();
  const accounts = new Map<string, UsageProviderQuota[]>();
  for (const quota of usage.providerQuotas) {
    const id = quota.account?.id ?? quota.id;
    const rows = accounts.get(id) ?? [];
    rows.push(quota);
    accounts.set(id, rows);
  }
  const checked = usage.providerQuotas[0]?.checkedAt;
  const commonTime =
    checked && usage.providerQuotas.every((row) => row.checkedAt === checked) ? checked : null;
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
        commonTime ? (
          <T>
            Checked <Var>{date.format(new Date(commonTime))}</Var>
          </T>
        ) : (
          <T>Remaining allowance reported by each provider, independent of local budgets.</T>
        )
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
        Array.from(accounts, ([id, rows]) => {
          const first = rows[0]!;
          const name = first.account?.name ?? first.label;
          return (
            <section data-quota-account="" key={id}>
              <div data-quota-name="">
                <ProviderMark id={resolveProviderMarkId(name, "custom")} size={18} />
                {name}
              </div>
              <div>
                {rows.map((q) => {
                  const remaining =
                    q.status === "measured" && q.usedPercent !== null ? 100 - q.usedPercent : null;
                  return (
                    <div key={q.id} data-quota-status={q.status}>
                      {q.balance ? (
                        <div data-quota-row="">
                          <span>
                            <strong>
                              {q.balance.currency}{" "}
                              {q.balance.amount.toLocaleString(locale, {
                                maximumFractionDigits: 8,
                              })}
                            </strong>{" "}
                            <T>Available balance</T>
                          </span>
                        </div>
                      ) : remaining === null ? (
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
                          <span data-period="">{q.account?.period}</span>
                          <span>
                            <strong>
                              {remaining > 0 && remaining < 0.01
                                ? "<0.01"
                                : Number(remaining.toFixed(2))}
                              %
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
                      {((q.checkedAt && !commonTime) || q.resetsAt) && (
                        <div data-quota-times="">
                          {q.checkedAt && !commonTime && (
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
              </div>
            </section>
          );
        })}
    </FormSection>
  );
}

function BotUsage({ usage }: { usage: UsageSettingsData }) {
  const gt = useGT();
  const [page, setPage] = useState(0);
  const rows = usage.byBot;
  const range = settingsPage(rows.length, page, 6);
  const visibleRows = rows.slice(range.start, range.end);
  const [solo, setSolo] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const selected = visibleRows.some(
    (row) => row.id === solo && usage.botDetails?.get(row.id)?.daily?.length,
  )
    ? solo
    : null;
  const active = selected ?? highlight;
  const controls = (id: string) => ({
    "aria-pressed": selected === id,
    onPointerEnter: () => setHighlight(id),
    onPointerLeave: () => setHighlight(null),
    onFocus: () => setHighlight(id),
    onBlur: () => setHighlight(null),
    onClick: () => setSolo(selected === id ? null : id),
  });
  const channels: Record<string, string> = {
    bot_main: gt("Direct chat"),
    bot_fork: gt("Fork"),
    room_member: gt("Room"),
    ephemeral_worker: gt("Worker"),
  };
  const loading = usage.isLoading || usage.attributionStatus === "loading";
  return (
    <section
      data-bot-usage=""
      onKeyDown={(event) => {
        if (selected && event.key === "Escape") {
          event.stopPropagation();
          setSolo(null);
        }
      }}
    >
      <strong>
        <T>Tokens by Bot</T>
      </strong>
      {loading ? (
        <p role="status">
          <T>Usage details are loading. Existing rows may be incomplete.</T>
        </p>
      ) : !usage.botAttributionAvailable ? (
        <p>
          <T>
            Bot, run, and attempt attribution is unavailable. Missing records are not zero usage.
          </T>
        </p>
      ) : rows.length === 0 ? (
        <p>
          <T>No records in this group.</T>
        </p>
      ) : (
        <p>
          <T>Includes delegated work. Costs are not available per Bot.</T>
        </p>
      )}
      <BotUsageTrend
        key={range.start}
        rows={visibleRows}
        details={usage.botDetails}
        selected={selected}
        active={active}
        controls={controls}
      />
      {visibleRows.map((row, index) => {
        const bot = usage.botDetails?.get(row.id);
        return (
          <button
            type="button"
            data-bot-tokens=""
            key={row.id}
            disabled={!bot?.daily?.some((p) => p.tokens !== null)}
            data-muted={active && active !== row.id ? "" : undefined}
            {...controls(row.id)}
          >
            <NeighborAvatar name={row.label} avatar={bot?.avatar ?? null} decorative size={36} />
            <span>
              <strong style={{ color: `var(--ex-graph-${index + 1})` }}>{row.label}</strong>
              <span data-token-channels="">
                {bot?.channels.map((part) => (
                  <span key={part.id}>
                    {channels[part.id]} {formatTokenCount(part.tokens)}
                  </span>
                ))}
              </span>
            </span>
            <span>
              <strong>{formatTokenCount(row.tokens)}</strong>
              {row.completeness === "partial" && (
                <span>
                  <T>Partial</T>
                </span>
              )}
            </span>
          </button>
        );
      })}
      {range.last > 0 && (
        <div className="mt-2 flex justify-end">
          <SettingsPager
            range={range}
            onChange={(next) => {
              setPage(next);
              setSolo(null);
              setHighlight(null);
            }}
          />
        </div>
      )}
    </section>
  );
}

function UsageTable({
  usage,
  metric,
}: {
  usage: UsageSettingsData;
  metric: Exclude<Metric, "limits" | "bots">;
}) {
  const gt = useGT();
  const [selectedGroup, setGroup] = useState<
    "byModel" | "byProvider" | "byRun" | "byAttempt" | "daily"
  >();
  const group =
    selectedGroup ?? (usage.byModel.length === 0 && usage.byRun.length > 0 ? "byRun" : "byModel");
  const [page, setPage] = useState(0);
  const total = metric === "tokens" ? usage.totalTokens : usage.estimatedCostUsd;
  const rows: readonly UsageBreakdownRow[] =
    group === "daily"
      ? usage.trend.map((d) => ({ ...d, records: null })).reverse()
      : [...usage[group]].sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1));
  const attributed = group === "byRun" || group === "byAttempt";
  const ranked = group === "byModel" || group === "byProvider";
  const range = settingsPage(rows.length, page, 6);
  const items = [
    { id: "byModel", label: <T>By model</T> },
    { id: "byProvider", label: <T>By provider</T> },
    { id: "daily", label: <T>Daily</T> },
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
          onValueChange={(next) => {
            setPage(0);
            setGroup(next);
          }}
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
        <table data-metric={metric}>
          <thead>
            <tr>
              {ranked && (
                <th data-usage-rank="" aria-label={gt("Rank")}>
                  #
                </th>
              )}
              <th data-usage-name="">{items.find((i) => i.id === group)?.label}</th>
              {attributed && (
                <th>
                  <T>Records</T>
                </th>
              )}
              <th>
                <T>Cost</T>
              </th>
              <th>
                <T>Share</T>
              </th>
              <th>
                <T>Tokens</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(range.start, range.end).map((row, index) => {
              const value = row[metric];
              const pct =
                total !== null && total > 0 && value !== null && !attributed
                  ? (value / total) * 100
                  : null;
              return (
                <tr key={row.id}>
                  {ranked && (
                    <td data-usage-rank="">
                      {value === null ? UNKNOWN_METRIC : range.start + index + 1}
                    </td>
                  )}
                  <td data-usage-name="">
                    <div>
                      {ranked && (
                        <ProviderMark
                          id={resolveProviderMarkId(row.detail ?? row.label, "custom")}
                          size={16}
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
                  {attributed && (
                    <td>{row.records === null ? UNKNOWN_METRIC : formatCountValue(row.records)}</td>
                  )}
                  <td data-value="costUsd">{usd(row.costUsd)}</td>
                  <td>
                    {pct === null ? (
                      UNKNOWN_METRIC
                    ) : (
                      <span data-usage-share="">
                        <span aria-hidden="true">
                          <span style={{ width: Math.min(pct, 100) + "%" }} />
                        </span>
                        {pct.toFixed(1)}%
                      </span>
                    )}
                  </td>
                  <td data-value="tokens">{formatTokenCount(row.tokens)}</td>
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
      {range.last > 0 && (
        <div className="mt-2 flex justify-end">
          <SettingsPager range={range} onChange={setPage} />
        </div>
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
            { id: "bots", label: <T>By Bot</T> },
            { id: "limits", label: <T>Account quotas</T> },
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
          {metric === "bots" ? (
            <BotUsage key={usage.windowDays} usage={usage} />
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
                  {usage.byProvider.length > 3 && (
                    <span className="text-(length:--ex-text-caption) text-(--ex-text-muted)">
                      <T>Top providers</T>
                    </span>
                  )}
                  {[...usage.byProvider]
                    .sort((a, b) => (b[metric] ?? -1) - (a[metric] ?? -1))
                    .slice(0, 3)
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
              <dl data-usage-totals="" data-metric={metric}>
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
                  <dt>{metric === "tokens" ? <T>Estimated cost</T> : <T>Tokens</T>}</dt>
                  <dd>
                    {metric === "tokens"
                      ? usd(usage.estimatedCostUsd)
                      : formatTokenCount(usage.totalTokens)}
                  </dd>
                </div>
                {metric === "tokens" && (
                  <>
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
                  </>
                )}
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
              <UsageTable key={usage.windowDays} usage={usage} metric={metric} />
            </>
          )}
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
      {metric !== "limits" && metric !== "bots" && (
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
