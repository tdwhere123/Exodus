import { T, useLocale, Var } from "gt-react";
import { FormSection } from "~/ui/form/FormSection";
import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { Button } from "~/ui/primitives/button";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";
import type { UsageProviderQuota, UsageSettingsData } from "../settingsTypes";

export function ProviderQuotas({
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
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={onRefresh}
            disabled={usage.checkingProviderQuotas}
          >
            <T>Check quotas</T>
          </Button>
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
