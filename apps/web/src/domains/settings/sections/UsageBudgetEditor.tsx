import { T, useGT, Var } from "gt-react";
import { useState } from "react";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import {
  commitCostCeiling,
  commitUsagePeriodBudgets,
  mergeAutomationDrafts,
  mergeBotBudgetDrafts,
} from "../connected/usageProjection";
import { SettingsGroup } from "../fields/SettingsFields";
import { BudgetInput, PeriodDraftFields } from "../hostBudgetControls";
import type { UsageBudgetEditor } from "../settingsTypes";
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

export function BudgetEditor({ budgets }: { readonly budgets: UsageBudgetEditor }) {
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
        title={<T>Budget controls</T>}
        description={
          <T>
            A hard ceiling stops an Automation claim when the ledger reaches it, or when the cost
            cannot be confirmed. A blank ceiling is no limit. Zero is a real ceiling.
          </T>
        }
      >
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
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => {
                          replaceGrant(grant.grantId, hostCeiling);
                          setD((c) => ({
                            ...c,
                            conflicts: c.conflicts.filter((id) => id !== grant.grantId),
                          }));
                        }}
                      >
                        <T>Discard edit</T>
                      </Button>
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
