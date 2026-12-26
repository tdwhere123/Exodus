import type { UsageSettingsData } from "../../settingsTypes";

const usageExportStatus = (u: UsageSettingsData) => {
  const rows = [...u.byBot, ...u.byRun, ...u.byAttempt];
  const attributionCompleteness =
    u.attributionStatus !== "ready"
      ? "unknown"
      : rows.every((row) => row.completeness === "complete")
        ? "complete"
        : rows.every(
              (row) =>
                row.completeness === undefined ||
                row.completeness === "unknown" ||
                row.completeness === "unavailable",
            )
          ? "unknown"
          : "partial";
  return {
    completeness:
      u.completeness === "complete" && attributionCompleteness === "complete"
        ? "complete"
        : (u.completeness === "unknown" || u.completeness === "unavailable") &&
            attributionCompleteness === "unknown"
          ? "unknown"
          : "partial",
    totalsCompleteness: u.completeness,
    attributionStatus: u.attributionStatus,
    attributionCompleteness,
  };
};

export const buildUsageExportJson = (u: UsageSettingsData) =>
  JSON.stringify(
    {
      windowDays: u.windowDays,
      ...usageExportStatus(u),
      totalTokens: u.totalTokens,
      estimatedCostUsd: u.estimatedCostUsd,
      byModel: u.byModel,
      byProvider: u.byProvider,
      byBot: u.byBot,
      byRun: u.byRun,
      byAttempt: u.byAttempt,
      trend: u.trend,
      providerQuotas: u.providerQuotas.filter((quota) => !quota.balance),
      pricing: u.pricing,
    },
    null,
    2,
  );

const csvCell = (v: string | number | null) =>
  v === null
    ? "unknown"
    : /[",\n\r]/u.test(String(v))
      ? `"${String(v).replaceAll('"', '""')}"`
      : String(v);

export function buildUsageExportCsv(u: UsageSettingsData): string {
  const status = usageExportStatus(u);
  const lines = [
    "section,id,label,detail,tokens,costUsd,records,completeness,totalsCompleteness,attributionStatus,attributionCompleteness",
  ];
  const add = (cols: ReadonlyArray<string | number | null>) =>
    lines.push(
      [...cols, status.totalsCompleteness, status.attributionStatus, status.attributionCompleteness]
        .map(csvCell)
        .join(","),
    );
  add([
    "summary",
    "",
    "",
    "",
    u.totalTokens,
    u.estimatedCostUsd,
    u.totalRecords ?? null,
    status.completeness,
  ]);
  for (const [sec, rows] of [
    ["model", u.byModel],
    ["provider", u.byProvider],
    ["bot", u.byBot],
    ["run", u.byRun],
    ["attempt", u.byAttempt],
  ] as const)
    for (const r of rows)
      add([
        sec,
        r.id,
        r.label,
        r.detail ?? "",
        r.tokens,
        r.costUsd,
        r.records,
        r.completeness ?? "",
      ]);
  for (const p of u.trend) add(["trend", p.id, p.label, "", p.tokens, p.costUsd, null, ""]);
  for (const q of u.providerQuotas)
    if (!q.balance)
      add([
        "quota",
        q.id,
        q.label,
        q.detail ?? q.status,
        "unknown",
        "unknown",
        q.status === "measured" ? q.usedPercent : null,
        q.status,
      ]);
  return lines.join("\n");
}
