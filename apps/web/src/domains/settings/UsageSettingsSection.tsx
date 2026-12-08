import { T, useGT, Var } from "gt-react";
import { useState } from "react";
import "./usageSettings.css";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, DownloadSimple } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { UsageDetailsSection } from "./sections/UsageDetailsSection";
import { PeriodDraftFields } from "./hostBudgetControls";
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
  type UsageBudgetEditor,
  type UsageBudgetReminder,
  type UsageCompletenessState,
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
  const [conflicts, setConflicts] = useState<ReadonlyArray<string>>([]);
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
    setConflicts([]);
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
      <FormSection title={<T>Budget controls</T>}>
        {budgets.reminders.length > 0 ? <BudgetStops reminders={budgets.reminders} /> : null}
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

  const adoptHostCeiling = (grantId: string) => {
    const live = budgets.automations.find((row) => row.grantId === grantId);
    if (live === undefined) return;
    setAutomations((current) => current.map((entry) => (entry.grantId === grantId ? live : entry)));
    setConflicts((current) => current.filter((id) => id !== grantId));
  };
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
        {!budgets.canSave ? (
          <p data-slot="usage-data-status" role="status">
            <T>Budget controls are read-only for this session. Existing limits remain active.</T>
          </p>
        ) : null}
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
            Each Automation grant sets its own cost ceiling but counts all spending by its Bot
            within the window, including chats and other Automations. Token ceilings apply only to
            global and Bot budgets.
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
            automations.map((grant) => {
              const conflicted = conflicts.includes(grant.grantId);
              const hostCeiling = budgets.automations.find((row) => row.grantId === grant.grantId);
              return (
                <FormRow
                  key={grant.grantId}
                  label={grant.label}
                  description={
                    conflicted ? (
                      <T>
                        Host ceiling <Var>{hostCeiling?.maxCostUnits ?? ""}</Var>
                      </T>
                    ) : (
                      <T>
                        Window <Var>{String(Math.round(grant.windowMs / 3_600_000))}</Var> h
                      </T>
                    )
                  }
                  control={
                    <span
                      data-slot="budget-fields"
                      data-ceiling-conflict={conflicted ? "true" : "false"}
                      data-host-ceiling={hostCeiling?.maxCostUnits ?? ""}
                    >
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
                      {conflicted ? (
                        <Button
                          size="xs"
                          variant="ghost-muted"
                          onClick={() => adoptHostCeiling(grant.grantId)}
                        >
                          <T>Discard edit</T>
                        </Button>
                      ) : null}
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
                          void Promise.resolve(
                            budgets.onSaveAutomationCeiling?.(
                              grant.grantId,
                              committed.value,
                              grant.revision,
                            ),
                          ).then((outcome) => {
                            if (outcome === "stale" || outcome === "conflict") {
                              setConflicts((current) =>
                                current.includes(grant.grantId)
                                  ? current
                                  : [...current, grant.grantId],
                              );
                            }
                          });
                        }}
                      >
                        <T>Save ceiling</T>
                      </Button>
                    </span>
                  }
                />
              );
            })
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
              disabled={usage.attributionStatus === "loading" || usage.isLoading === true}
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
              disabled={usage.attributionStatus === "loading" || usage.isLoading === true}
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

      {usage.budgets ? (
        <UsageBudgetEditor budgets={usage.budgets} />
      ) : (
        <FormSection title={<T>Budget controls</T>}>
          <p data-slot="usage-data-status" role="status">
            <T>Budget settings are not available. Existing limits are not changed.</T>
          </p>
        </FormSection>
      )}

      <div data-slot="usage-supporting-metrics">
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
      </div>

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

      <UsageDetailsSection usage={usage} />
    </>
  );
}
