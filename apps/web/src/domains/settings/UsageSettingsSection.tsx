import { T, useGT, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowClockwise, DownloadSimple } from "~/ui/icons";
import { SegmentedControl, type SegmentedControlItem } from "~/ui/navigation/SegmentedControl";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  buildUsageExportCsv,
  buildUsageExportJson,
  commitCostCeiling,
  commitUsagePeriodBudgets,
  mergeAutomationDrafts,
  mergeBotBudgetDrafts,
} from "./connected/usageProjection";
import { SettingsGroup } from "./fields/SettingsFields";
import { BudgetInput, PeriodDraftFields } from "./hostBudgetControls";
import { MeasuredSparkline } from "./sections/MeasuredSparkline";
import {
  formatCountValue,
  formatTokenCount,
  UNKNOWN_METRIC,
  type SettingsSurfaceProps,
  type UsageBreakdownRow,
  type UsageBudgetEditor,
  type UsageBudgetReminder,
  type UsageProviderQuota,
  type UsageSettingsData,
  type UsageWindowDays,
} from "./settingsTypes";
import "./settings.css";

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
const cLbl = "text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)";
const cName =
  "text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(--ex-text) tabular-nums";
const cCost =
  "min-w-13 text-end font-mono text-(length:--ex-text-caption) text-(--ex-text-muted) tabular-nums";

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
      {reminders.length === 0 ? (
        <FormRow
          label={<T>No budget stop recorded</T>}
          description={
            <T>
              Spent totals stay hidden until the server reports a stop. Unknown cost is not shown as
              zero.
            </T>
          }
        />
      ) : (
        reminders.map((r) => (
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
        ))
      )}
    </InsetGroup>
  );
}

function MeterRow(p: {
  readonly quotaStatus?: UsageProviderQuota["status"];
  readonly label: string;
  readonly badge?: ReactNode;
  readonly meta?: string;
  readonly tokens?: number | null;
  readonly value: ReactNode;
  readonly barRatio: number | null;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 py-2" data-quota-status={p.quotaStatus}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-3">
        {p.badge || p.meta ? (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className={`${cName} wrap-anywhere`}>{p.label}</span>
            {p.badge}
            {p.meta ? <span className={`${cLbl} wrap-anywhere`}>{p.meta}</span> : null}
          </div>
        ) : (
          <span className={`${cName} truncate`}>{p.label}</span>
        )}
        {p.tokens !== undefined ? (
          <div className="inline-flex flex-none items-baseline gap-3 font-mono text-(length:--ex-text-caption) tabular-nums">
            <span className="text-(--ex-text)">{formatTokenCount(p.tokens)}</span>
            <span className={cCost}>{p.value}</span>
          </div>
        ) : (
          <span className={cCost}>{p.value}</span>
        )}
      </div>
      {p.barRatio !== null ? (
        <div
          className="h-1 w-full overflow-hidden rounded-(--ex-radius-pill) bg-(--ex-well-bg)"
          aria-hidden="true"
        >
          <div
            className="h-full rounded-(--ex-radius-pill) bg-(--ex-accent) transition-[width] duration-(--ex-duration-card) ease-(--ex-ease-smooth)"
            style={{ width: `${p.barRatio}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function UsageCategory({
  title,
  rows,
  emptyTitle,
  emptyDescription,
}: {
  readonly title: ReactNode;
  readonly rows: ReadonlyArray<UsageBreakdownRow>;
  readonly emptyTitle: ReactNode;
  readonly emptyDescription: ReactNode;
}) {
  const gt = useGT();
  const max = rows.reduce((m, r) => (r.tokens !== null && r.tokens > m ? r.tokens : m), 0);
  return (
    <details data-slot="usage-metric-category">
      <summary>
        <span>{title}</span>
        {rows.length > 0 ? (
          <span className="ms-2 text-(length:--ex-text-caption) text-(--ex-text-muted)">
            {formatCountValue(rows.length)}
          </span>
        ) : null}
      </summary>
      <InsetGroup>
        {rows.length === 0 ? (
          <FormRow label={emptyTitle} description={emptyDescription} />
        ) : (
          rows.map((r) => (
            <MeterRow
              key={r.id}
              label={r.label}
              badge={
                r.completeness === "partial" || r.completeness === "unknown" ? (
                  <Badge size="sm" variant={r.completeness === "partial" ? "warning" : "secondary"}>
                    {r.completeness === "partial" ? <T>Partial</T> : <T>Unknown</T>}
                  </Badge>
                ) : undefined
              }
              meta={[
                r.detail,
                r.workerAttempt ? gt("Worker attempt") : null,
                r.records === null
                  ? gt("Turns unknown")
                  : gt("{count} turns", { count: formatCountValue(r.records) }),
              ]
                .filter(Boolean)
                .join(" · ")}
              tokens={r.tokens}
              value={usd(r.costUsd)}
              barRatio={
                r.tokens !== null && max > 0
                  ? Math.max(4, Math.min(100, Math.round((r.tokens / max) * 100)))
                  : 0
              }
            />
          ))
        )}
      </InsetGroup>
    </details>
  );
}

const initBudgets = (b: UsageBudgetEditor) => ({
  draftKey: b.savedKey,
  catalogKey: b.catalogKey ?? "",
  grantsKey: b.grantsKey ?? "",
  global: b.global,
  bots: b.bots,
  automations: b.automations,
  selectedBot: b.bots[0]?.botId ?? "",
  invalid: [] as ReadonlyArray<string>,
  automationInvalid: [] as ReadonlyArray<string>,
  conflicts: [] as ReadonlyArray<string>,
});

function BudgetEditor({ budgets }: { readonly budgets: UsageBudgetEditor }) {
  const gt = useGT();
  const [cat, gr] = [budgets.catalogKey ?? "", budgets.grantsKey ?? ""];
  const [d, setD] = useState(() => initBudgets(budgets));
  const patchD = (p: Partial<ReturnType<typeof initBudgets>>) => setD((c) => ({ ...c, ...p }));
  if (d.draftKey !== budgets.savedKey) setD(initBudgets(budgets));
  else if (d.catalogKey !== cat || d.grantsKey !== gr) {
    const bots = d.catalogKey !== cat ? mergeBotBudgetDrafts(d.bots, budgets.bots) : d.bots;
    patchD({
      catalogKey: cat,
      grantsKey: gr,
      bots,
      selectedBot: bots.some((b) => b.botId === d.selectedBot)
        ? d.selectedBot
        : (bots[0]?.botId ?? ""),
      automations:
        d.grantsKey !== gr
          ? mergeAutomationDrafts(d.automations, budgets.automations)
          : d.automations,
    });
  }

  if (budgets.settingsRead === false) {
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

  const disabled = !budgets.canSave || !budgets.onSavePeriods;
  const grantOff = !budgets.canSave || !budgets.onSaveAutomationCeiling;
  const selected = d.bots.find((b) => b.botId === d.selectedBot) ?? d.bots[0];
  const replaceGrant = (id: string, next: (typeof d.automations)[number]) =>
    setD((c) => ({ ...c, automations: c.automations.map((g) => (g.grantId === id ? next : g)) }));
  const savePeriods = () => {
    const res = commitUsagePeriodBudgets({ global: d.global, bots: d.bots });
    patchD({ invalid: res.ok ? [] : res.fields });
    if (res.ok) budgets.onSavePeriods?.(res.value);
  };
  const saveGrant = (grant: (typeof d.automations)[number]) => {
    const res = commitCostCeiling(grant.maxCostUnits);
    if (!res.ok) return patchD({ automationInvalid: [...d.automationInvalid, grant.grantId] });
    patchD({ automationInvalid: d.automationInvalid.filter((id) => id !== grant.grantId) });
    void Promise.resolve(
      budgets.onSaveAutomationCeiling?.(grant.grantId, res.value, grant.revision),
    ).then((out) => {
      if ((out === "stale" || out === "conflict") && !d.conflicts.includes(grant.grantId))
        setD((c) => ({ ...c, conflicts: [...c.conflicts, grant.grantId] }));
    });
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

      <SettingsGroup title={<T>Global period budgets</T>}>
        <PeriodDraftFields
          prefix="global"
          value={d.global}
          invalid={d.invalid}
          disabled={disabled}
          onChange={(global) => patchD({ global })}
        />
      </SettingsGroup>

      <SettingsGroup title={<T>Bot period budgets</T>}>
        {d.bots.length === 0 ? (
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
                  onChange={(e) => patchD({ selectedBot: e.currentTarget.value })}
                >
                  {d.bots.map((b) => (
                    <option key={b.botId} value={b.botId}>
                      {b.label}
                    </option>
                  ))}
                </select>
              }
            />
            {selected ? (
              <PeriodDraftFields
                prefix={`bot.${selected.botId}`}
                value={selected.periods}
                invalid={d.invalid}
                disabled={disabled}
                onChange={(periods) =>
                  setD((c) => ({
                    ...c,
                    bots: c.bots.map((b) => (b.botId === selected.botId ? { ...b, periods } : b)),
                  }))
                }
              />
            ) : null}
          </>
        )}
        <FormRow
          label={<T>Save period budgets</T>}
          description={
            d.invalid.length > 0 ? (
              <T>A ceiling must be blank, or a finite cost, or a whole token count.</T>
            ) : (
              <T>Saving replaces the global ceilings and every listed Bot ceiling.</T>
            )
          }
          control={
            <Button size="xs" variant="secondary" disabled={disabled} onClick={savePeriods}>
              <T>Save budgets</T>
            </Button>
          }
        />
      </SettingsGroup>

      <SettingsGroup
        title={<T>Automation cost ceilings</T>}
        description={
          <T>
            Each Automation grant sets its own cost ceiling but counts all spending by its Bot
            within the window, including chats and other Automations. Token ceilings apply only to
            global and Bot budgets.
          </T>
        }
      >
        {d.automations.length === 0 ? (
          <FormRow
            label={<T>No Automation grant</T>}
            description={<T>An active grant can have its cost ceiling set here.</T>}
          />
        ) : (
          d.automations.map((grant) => {
            const hostCeiling = budgets.automations.find((r) => r.grantId === grant.grantId);
            const conflicted = d.conflicts.includes(grant.grantId);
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
                    className="inline-flex flex-wrap items-center justify-end gap-2"
                    data-slot="budget-fields"
                    data-ceiling-conflict={conflicted ? "true" : "false"}
                    data-host-ceiling={hostCeiling?.maxCostUnits ?? ""}
                  >
                    <BudgetInput
                      ariaLabel={gt("Automation cost ceiling for {name}", { name: grant.label })}
                      invalid={d.automationInvalid.includes(grant.grantId)}
                      inputMode="decimal"
                      disabled={grantOff}
                      placeholder={gt("No cost ceiling")}
                      value={grant.maxCostUnits}
                      onValueChange={(maxCostUnits) =>
                        replaceGrant(grant.grantId, { ...grant, maxCostUnits })
                      }
                    />
                    {conflicted && hostCeiling ? (
                      <ActBtn
                        onClick={() => {
                          replaceGrant(grant.grantId, hostCeiling);
                          setD((c) => ({
                            ...c,
                            conflicts: c.conflicts.filter((id) => id !== grant.grantId),
                          }));
                        }}
                      >
                        <T>Discard edit</T>
                      </ActBtn>
                    ) : null}
                    <Button
                      size="xs"
                      variant="secondary"
                      disabled={grantOff}
                      onClick={() => saveGrant(grant)}
                    >
                      <T>Save ceiling</T>
                    </Button>
                  </span>
                }
              />
            );
          })
        )}
      </SettingsGroup>
    </>
  );
}

export function UsageSettingsSection({
  usage: provided,
  onChangeUsageWindow,
  onRefreshUsage,
  onRefreshUsageRates,
}: Pick<
  SettingsSurfaceProps,
  "usage" | "onChangeUsageWindow" | "onRefreshUsage" | "onRefreshUsageRates"
>) {
  const gt = useGT();
  const usage = provided ?? EMPTY_USAGE;
  const exportOff = usage.attributionStatus === "loading" || usage.isLoading === true;
  const measured = usage.trend.filter((p) => p.tokens !== null).length;
  const winItems: ReadonlyArray<SegmentedControlItem<`${UsageWindowDays}`>> = [
    { id: "7", label: <T>7d</T>, disabled: !onChangeUsageWindow },
    { id: "30", label: <T>30d</T>, disabled: !onChangeUsageWindow },
    { id: "90", label: <T>90d</T>, disabled: !onChangeUsageWindow },
  ];
  const attr = usage.botAttributionAvailable;
  const stat = (key: string, label: ReactNode, val: ReactNode) => (
    <div
      key={key}
      className="flex flex-col gap-1.5 rounded-(--ex-radius-card) bg-(--ex-well-bg) px-3.5 py-3"
    >
      <span className={cLbl}>{label}</span>
      <span className="text-(length:--ex-text-title) leading-(--ex-leading-title) font-medium text-(--ex-text) tabular-nums">
        {val}
      </span>
    </div>
  );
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
  const detailMsgs: ReadonlyArray<readonly [string, ReactNode]> = [
    ...(usage.isLoading || usage.attributionStatus === "loading"
      ? ([
          [
            "loading",
            <T key="loading">Usage details are loading. Existing rows may be incomplete.</T>,
          ],
        ] as const)
      : []),
    ...(usage.attributionStatus !== "loading" &&
    (usage.attributionStatus === "unavailable" || !attr)
      ? ([
          [
            "no-attr",
            <T key="no-attr">
              Bot, run, and attempt attribution is unavailable. Missing records are not zero usage.
            </T>,
          ],
        ] as const)
      : []),
    ...(usage.completeness !== "complete"
      ? ([
          [
            "incomplete",
            <T key="incomplete">
              Usage data is incomplete or unknown. Expand a category for the available records.
            </T>,
          ],
        ] as const)
      : []),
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
          <div className="inline-flex min-w-0 flex-wrap items-center gap-2">
            <SegmentedControl
              ariaLabel={gt("Usage timeframe")}
              items={winItems}
              value={`${usage.windowDays}` as `${UsageWindowDays}`}
              onValueChange={(v) => onChangeUsageWindow?.(Number(v) as UsageWindowDays)}
            />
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
        }
      >
        <div
          className="grid grid-cols-[repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-2.5"
          aria-label={gt("Usage summary")}
        >
          {stat(
            "completeness",
            <T>Completeness</T>,
            <Badge size="sm" variant={usage.completeness === "partial" ? "warning" : "secondary"}>
              {usage.completeness === "complete" ? (
                <T>Complete</T>
              ) : usage.completeness === "partial" ? (
                <T>Partial</T>
              ) : (
                <T>Unknown</T>
              )}
            </Badge>,
          )}
          {stat(
            "tokens",
            <T>
              Tokens (<Var>{usage.windowDays}</Var>d)
            </T>,
            formatTokenCount(usage.totalTokens),
          )}
          {stat("cost", <T>Estimated cost</T>, usd(usage.estimatedCostUsd))}
          {stat(
            "records",
            <T>Recorded turns</T>,
            usage.totalRecords !== null ? formatCountValue(usage.totalRecords) : UNKNOWN_METRIC,
          )}
        </div>
      </FormSection>

      {usage.budgets ? (
        <BudgetEditor budgets={usage.budgets} />
      ) : (
        <FormSection title={<T>Budget controls</T>}>
          <p data-slot="usage-data-status" role="status">
            <T>Budget settings are not available. Existing limits are not changed.</T>
          </p>
        </FormSection>
      )}

      <div className="my-7" data-slot="usage-supporting-metrics">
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
          <FormRow label={<T>Pricing catalog</T>} description={pricingDesc[usage.pricing.status]} />
        </SettingsGroup>

        {measured === 0 ? (
          <SettingsGroup title={<T>Trend</T>}>
            <FormRow
              label={<T>Trend unknown</T>}
              description={<T>Days without a complete sample are left blank, not drawn as zero.</T>}
            />
          </SettingsGroup>
        ) : (
          <FormSection title={<T>Trend</T>}>
            <div className="flex min-w-0 flex-col gap-1.5 py-2" data-measured={measured}>
              <MeasuredSparkline
                values={usage.trend.map((p) => p.tokens)}
                label={gt("Token trend")}
              />
            </div>
          </FormSection>
        )}
      </div>

      <SettingsGroup title={<T>Provider quotas</T>}>
        {usage.providerQuotas.length === 0 ? (
          <FormRow
            label={<T>Quota unknown</T>}
            description={<T>No provider reported a rate limit or quota for this host.</T>}
          />
        ) : (
          usage.providerQuotas.map((q) => (
            <MeterRow
              key={q.id}
              quotaStatus={q.status}
              label={q.label}
              value={
                q.status === "measured" && q.usedPercent !== null ? (
                  `${Math.round(q.usedPercent)}%`
                ) : q.status === "zero-cap" ? (
                  <T>Spend cap is $0</T>
                ) : q.status === "unavailable" ? (
                  <T>Unavailable</T>
                ) : (
                  UNKNOWN_METRIC
                )
              }
              barRatio={
                q.status === "measured"
                  ? q.usedPercent !== null
                    ? Math.max(0, Math.min(100, q.usedPercent))
                    : 0
                  : null
              }
            />
          ))
        )}
      </SettingsGroup>

      <FormSection
        title={<T>Usage details</T>}
        description={
          <T>
            Expand a category to inspect the recorded rows. Counts are records, not a measure of
            completeness.
          </T>
        }
      >
        <div className="space-y-1.5" data-slot="usage-data-status" role="status">
          {detailMsgs.map(([k, node]) => (
            <p key={k}>{node}</p>
          ))}
        </div>
        <UsageCategory
          title={<T>By model</T>}
          rows={usage.byModel}
          emptyTitle={<T>No model usage recorded</T>}
          emptyDescription={<T>Completed turns with reported token usage appear here.</T>}
        />
        <UsageCategory
          title={<T>By provider</T>}
          rows={usage.byProvider}
          emptyTitle={<T>No provider usage recorded</T>}
          emptyDescription={<T>Usage grouped by connected provider appears here.</T>}
        />
        <UsageCategory
          title={<T>By Bot</T>}
          rows={usage.byBot}
          emptyTitle={
            usage.attributionStatus === "loading" ? (
              <T>Loading Bot attribution</T>
            ) : attr ? (
              <T>No Bot usage recorded</T>
            ) : (
              <T>Bot attribution unavailable</T>
            )
          }
          emptyDescription={
            attr ? (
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
        <UsageCategory
          title={<T>By run</T>}
          rows={usage.byRun}
          emptyTitle={attr ? <T>No run usage recorded</T> : <T>Run attribution unavailable</T>}
          emptyDescription={
            <T>Each run keeps its own token total. Unknown runs are not shown as zero.</T>
          }
        />
        <UsageCategory
          title={<T>By attempt</T>}
          rows={usage.byAttempt}
          emptyTitle={
            attr ? <T>No worker attempt usage recorded</T> : <T>Attempt attribution unavailable</T>
          }
          emptyDescription={<T>Worker attempts are listed separately from the Bot's own runs.</T>}
        />
      </FormSection>
    </>
  );
}
