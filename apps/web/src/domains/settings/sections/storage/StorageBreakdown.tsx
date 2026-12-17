import { T, Var, useLocale } from "gt-react";
import type { BackupManageResult } from "@exodus/contracts/host";
import { formatBytes } from "~/ui/formatBytes";
import { UNKNOWN_METRIC } from "../../settingsTypes";
import "./storageBreakdown.css";

const categories = [
  ["documents", <T key="d">Documents</T>, "var(--ex-accent)"],
  ["persona", <T key="p">Personas</T>, "var(--ex-error)"],
  ["attachments", <T key="a">Attachments</T>, "var(--ex-info)"],
  ["workflows", <T key="w">Workflows</T>, "var(--ex-text)"],
  ["cache", <T key="c">Browser cache</T>, "var(--ex-warning)"],
  ["logs", <T key="l">Logs</T>, "var(--ex-text-muted)"],
] as const;

export function StorageBreakdown({
  data,
  database,
}: {
  data: BackupManageResult;
  database: string | undefined;
}) {
  const percent = new Intl.NumberFormat(useLocale(), {
    style: "percent",
    maximumFractionDigits: 1,
  });
  // Only directory measurements have raw bytes. Eligible bytes are already included.
  const measured = categories.flatMap(([key]) => data[key] ?? []);
  const total = measured.reduce((sum, usage) => sum + usage.bytes, 0);
  let offset = 0;
  const rows = [];
  for (const [key, label, token] of categories) {
    const usage = data[key];
    const start = offset;
    if (usage) offset += usage.bytes;
    const color = `color-mix(in oklab, ${token} 68%, var(--ex-surface))`;
    rows.push({
      key,
      label,
      usage,
      color,
      stop:
        usage && usage.bytes > 0
          ? `${color} ${(start / total) * 100}% ${(offset / total) * 100}%`
          : null,
    });
  }
  const stops = rows.flatMap((row) => row.stop ?? []);
  return (
    <>
      <div data-slot="storage-breakdown">
        <div data-slot="storage-total">
          {total > 0 && (
            <span
              aria-hidden="true"
              style={{
                background:
                  stops.length === 1
                    ? rows.find((row) => row.stop)?.color
                    : `conic-gradient(${stops.join(", ")})`,
              }}
            />
          )}
          <strong>{measured.length ? formatBytes(total) : UNKNOWN_METRIC}</strong>
          {measured.length === 0 ? (
            <T>Unavailable</T>
          ) : measured.length < categories.length ? (
            <T>Measured files only</T>
          ) : (
            <T>Files</T>
          )}
        </div>
        <dl data-slot="storage-legend">
          {rows.map(({ key, label, usage, color }) => (
            <div key={key}>
              <dt>
                <span aria-hidden="true" style={{ background: usage ? color : undefined }} />
                {label}
              </dt>
              <dd>
                {usage && total > 0
                  ? usage.bytes > 0 && usage.bytes / total < 0.001
                    ? `<${percent.format(0.001)}`
                    : percent.format(usage.bytes / total)
                  : UNKNOWN_METRIC}
              </dd>
              <dd>{usage ? formatBytes(usage.bytes) : UNKNOWN_METRIC}</dd>
              {usage && usage.eligible > 0 && (
                <dd>
                  <T>
                    <Var>{formatBytes(usage.eligible)}</Var> reclaimable
                  </T>
                </dd>
              )}
            </div>
          ))}
        </dl>
      </div>
      <dl data-slot="storage-database">
        <dt>
          <T>Database (separate)</T>
        </dt>
        <dd>{database ?? UNKNOWN_METRIC}</dd>
      </dl>
    </>
  );
}
