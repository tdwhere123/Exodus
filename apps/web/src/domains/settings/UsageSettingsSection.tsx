import { T, useGT, Var } from "gt-react";
import { useState } from "react";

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
  commitCostCeiling,
  commitUsagePeriodBudgets,
  mergeAutomationDrafts,
  mergeBotBudgetDrafts,
} from "./connected/usageProjection";
import {
  formatCountValue,
  formatTokenCount,
  formatUsdAmount,
  UNKNOWN_METRIC,
  type UsageBreakdownRow,
  type UsageBudgetEditor,
  type UsageBudgetReminder,
  type UsageCompletenessState,
  type UsagePeriodDraft,
  type UsagePeriodSetDraft,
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
    <div
      data-slot="usage-trend"
      data-measured={points.filter((point) => point.tokens !== null).length}
    >
      <MeasuredSparkline values={points.map((point) => point.tokens)} label={gt("Token trend")} />
    </div>
  );
}

function PeriodDraftFields({
  prefix,
  value,
  invalid,
  disabled,
  onChange,
}: {
  readonly prefix: string;
  readonly value: UsagePeriodSetDraft;
  readonly invalid: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onChange: (next: UsagePeriodSetDraft) => void;
}) {
  const gt = useGT();
  const periods = [
    ["day", gt("Day")],
    ["week", gt("Week")],
    ["month", gt("Month")],
  ] as const;
  return (
    <>
      {periods.map(([period, label]) => {
        const draft = value[period];
        const update = (patch: Partial<UsagePeriodDraft>) =>
          onChange({ ...value, [period]: { ...draft, ...patch } });
        return (
          <FormRow
            key={period}
            label={label}
            control={
              <span data-slot="budget-fields" data-budget-scope={prefix}>
                <input
                  aria-label={gt("{period} cost ceiling", { period: label })}
                  data-slot="budget-field"
                  data-invalid={invalid.includes(`${prefix}.${period}.cost`) ? "" : undefined}
                  inputMode="decimal"
                  disabled={disabled}
                  placeholder={gt("No cost ceiling")}
                  value={draft.maxCostUnits}
                  onChange={(event) => update({ maxCostUnits: event.currentTarget.value })}
                />
                <input
                  aria-label={gt("{period} token ceiling", { period: label })}
                  data-slot="budget-field"
                  data-invalid={invalid.includes(`${prefix}.${period}.tokens`) ? "" : undefined}
                  inputMode="numeric"
                  disabled={disabled}
                  placeholder={gt("No token ceiling")}
                  value={draft.maxTokens}
                  onChange={(event) => update({ maxTokens: event.currentTarget.value })}
                />
                <select
                  aria-label={gt("{period} enforcement", { period: label })}
                  data-slot="budget-field"
                  disabled={disabled}
                  value={draft.enforcement}
                  onChange={(event) =>
                    update({ enforcement: event.currentTarget.value === "hard" ? "hard" : "soft" })
                  }
                >
                  <option value="soft">{gt("Soft")}</option>
                  <option value="hard">{gt("Hard")}</option>
                </select>
              </span>
            }
          />
        );
      })}
    </>
  );
}

function reminderCeiling(reminder: UsageBudgetReminder) {
  if (reminder.ceiling === null) return null;
  return reminder.limit === "tokens"
    ? formatTokenCount(reminder.ceiling)
    : formatUsdAmount(reminder.ceiling);
}

function BudgetStops({ reminders }: { readonly reminders: ReadonlyArray<UsageBudgetReminder> }) {
  if (reminders.length === 0) {
    return (
      <InsetGroup>
        <FormRow
          label={<T>No budget stop recorded</T>}
          description={
            <T>
              Spent totals stay hidden until the server reports a stop. Unknown cost is not shown as
              zero.
            </T>
          }
        />
      </InsetGroup>
    );
  }
  return (
    <InsetGroup>
      {reminders.map((reminder) => (
        <div
          key={reminder.id}
          data-slot="usage-budget-reminder"
          data-reminder-kind={reminder.kind}
          data-spent="unknown"
        >
          <FormRow
            label={reminder.kind === "exceeded" ? <T>Limit reached</T> : <T>Limit not confirmed</T>}
            description={reminder.detail}
            control={
              <span data-slot="usage-budget-measured">
                {reminderCeiling(reminder) ?? UNKNOWN_METRIC}
              </span>
            }
          />
        </div>
      ))}
    </InsetGroup>
  );
}

function UsageBudgetEditor({ budgets }: { readonly budgets: UsageBudgetEditor }) {
  const gt = useGT();
  const settingsRead = budgets.settingsRead !== false;
  const nextCatalog = budgets.catalogKey ?? "";
  const nextGrants = budgets.grantsKey ?? "";
  const [draftKey, setDraftKey] = useState(budgets.savedKey);
  const [catalogKey, setCatalogKey] = useState(nextCatalog);
  const [grantsKey, setGrantsKey] = useState(nextGrants);
  const [global, setGlobal] = useState(budgets.global);
  const [bots, setBots] = useState(budgets.bots);
  const [automations, setAutomations] = useState(budgets.automations);
  const [selectedBot, setSelectedBot] = useState(budgets.bots[0]?.botId ?? "");
  const [invalid, setInvalid] = useState<ReadonlyArray<string>>([]);
  const [automationInvalid, setAutomationInvalid] = useState<ReadonlyArray<string>>([]);
  if (draftKey !== budgets.savedKey) {
    setDraftKey(budgets.savedKey);
    setCatalogKey(nextCatalog);
    setGrantsKey(nextGrants);
    setGlobal(budgets.global);
    setBots(budgets.bots);
    setAutomations(budgets.automations);
    setSelectedBot(budgets.bots[0]?.botId ?? "");
    setInvalid([]);
    setAutomationInvalid([]);
  } else {
    if (catalogKey !== nextCatalog) {
      setCatalogKey(nextCatalog);
      setBots(mergeBotBudgetDrafts(bots, budgets.bots));
      if (!budgets.bots.some((bot) => bot.botId === selectedBot)) {
        setSelectedBot(budgets.bots[0]?.botId ?? "");
      }
    }
    if (grantsKey !== nextGrants) {
      setGrantsKey(nextGrants);
      setAutomations(mergeAutomationDrafts(automations, budgets.automations));
    }
  }
  if (!settingsRead) {
    return (
      <FormSection title={<T>Budget settings are not loaded</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Budget settings are not loaded</T>}
            description={
              <T>
                Existing ceilings stay in place until this host's settings have been read. Unknown
                cost is not shown as zero.
              </T>
            }
            control={<span data-slot="usage-budget-readiness" data-read="false" />}
          />
        </InsetGroup>
      </FormSection>
    );
  }

  const disabled = !budgets.canSave || !budgets.onSavePeriods;
  const selected = bots.find((bot) => bot.botId === selectedBot) ?? bots[0];
  const updateBot = (botId: string, periods: UsagePeriodSetDraft) => {
    setBots((current) => current.map((bot) => (bot.botId === botId ? { ...bot, periods } : bot)));
  };

  return (
    <>
      <FormSection
        title={<T>Budget stops</T>}
        description={
          <T>
            A hard ceiling stops an Automation claim when the ledger reaches it, or when the cost
            cannot be confirmed. A blank ceiling is no limit. Zero is a real ceiling.
          </T>
        }
      >
        <BudgetStops reminders={budgets.reminders} />
      </FormSection>
      <FormSection title={<T>Global period budgets</T>}>
        <InsetGroup>
          <PeriodDraftFields
            prefix="global"
            value={global}
            invalid={invalid}
            disabled={disabled}
            onChange={setGlobal}
          />
        </InsetGroup>
      </FormSection>
      <FormSection title={<T>Bot period budgets</T>}>
        <InsetGroup>
          {bots.length === 0 ? (
            <FormRow
              label={<T>No Bot to budget</T>}
              description={<T>Bot ceilings appear here once a Bot exists on this host.</T>}
            />
          ) : (
            <>
              <FormRow
                label={<T>Bot</T>}
                control={
                  <select
                    aria-label={gt("Bot budget")}
                    data-slot="budget-field"
                    disabled={disabled}
                    value={selected?.botId ?? ""}
                    onChange={(event) => setSelectedBot(event.currentTarget.value)}
                  >
                    {bots.map((bot) => (
                      <option key={bot.botId} value={bot.botId}>
                        {bot.label}
                      </option>
                    ))}
                  </select>
                }
              />
              {selected ? (
                <PeriodDraftFields
                  prefix={`bot.${selected.botId}`}
                  value={selected.periods}
                  invalid={invalid}
                  disabled={disabled}
                  onChange={(periods) => updateBot(selected.botId, periods)}
                />
              ) : null}
            </>
          )}
          <FormRow
            label={<T>Save period budgets</T>}
            description={
              invalid.length > 0 ? (
                <T>A ceiling must be blank, or a finite cost, or a whole token count.</T>
              ) : (
                <T>Saving replaces the global ceilings and every listed Bot ceiling.</T>
              )
            }
            control={
              <Button
                size="xs"
                variant="secondary"
                disabled={disabled}
                onClick={() => {
                  const committed = commitUsagePeriodBudgets({ global, bots });
                  if (!committed.ok) {
                    setInvalid(committed.fields);
                    return;
                  }
                  setInvalid([]);
                  budgets.onSavePeriods?.(committed.value);
                }}
              >
                <T>Save budgets</T>
              </Button>
            }
          />
        </InsetGroup>
      </FormSection>
      <FormSection
        title={<T>Automation cost ceilings</T>}
        description={
          <T>
            Each grant has a sliding cost window and no separate token ceiling. Token limits stay on
            the global and Bot periods.
          </T>
        }
      >
        <InsetGroup>
          {automations.length === 0 ? (
            <FormRow
              label={<T>No Automation grant</T>}
              description={<T>An active grant can have its cost ceiling set here.</T>}
            />
          ) : (
            automations.map((grant) => (
              <FormRow
                key={grant.grantId}
                label={grant.label}
                description={
                  <T>
                    Window <Var>{String(Math.round(grant.windowMs / 3_600_000))}</Var> h
                  </T>
                }
                control={
                  <span data-slot="budget-fields">
                    <input
                      aria-label={gt("Automation cost ceiling for {name}", { name: grant.label })}
                      data-slot="budget-field"
                      data-invalid={automationInvalid.includes(grant.grantId) ? "" : undefined}
                      inputMode="decimal"
                      disabled={!budgets.canSave || !budgets.onSaveAutomationCeiling}
                      placeholder={gt("No cost ceiling")}
                      value={grant.maxCostUnits}
                      onChange={(event) => {
                        const maxCostUnits = event.currentTarget.value;
                        setAutomations((current) =>
                          current.map((entry) =>
                            entry.grantId === grant.grantId ? { ...entry, maxCostUnits } : entry,
                          ),
                        );
                      }}
                    />
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={!budgets.canSave || !budgets.onSaveAutomationCeiling}
                      onClick={() => {
                        const committed = commitCostCeiling(grant.maxCostUnits);
                        if (!committed.ok) {
                          setAutomationInvalid((current) => [...current, grant.grantId]);
                          return;
                        }
                        setAutomationInvalid((current) =>
                          current.filter((id) => id !== grant.grantId),
                        );
                        budgets.onSaveAutomationCeiling?.(
                          grant.grantId,
                          committed.value,
                          grant.revision,
                        );
                      }}
                    >
                      <T>Save ceiling</T>
                    </Button>
                  </span>
                }
              />
            ))
          )}
        </InsetGroup>
      </FormSection>
    </>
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
                downloadText("exodus-usage.json", buildUsageExportJson(usage), "application/json")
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

      {usage.budgets ? <UsageBudgetEditor budgets={usage.budgets} /> : null}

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
          emptyDescription={<T>Worker attempts are listed separately from the Bot's own runs.</T>}
        />
      </FormSection>
    </>
  );
}
