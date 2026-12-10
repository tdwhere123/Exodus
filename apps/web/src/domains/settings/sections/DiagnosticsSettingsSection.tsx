import { T } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { ArrowSquareOut, BookOpen, Check, Copy } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { SettingsActionRow, SettingsGroup } from "../fields/SettingsFields";
import { OpenSourceLicensesDialog } from "../OpenSourceLicensesDialog";
import type { SettingsSurfaceProps } from "../settingsTypes";
import { AboutUpdatesSection } from "./AboutUpdatesSection";
import "../settings.css";

export function DiagnosticsSettingsSection({
  diagnostics,
  onCopyDiagnostics,
  diagnosticsCopied,
  onOpenLogs,
  onClearCache,
  onReclaimDatabase,
  onOpenLicenses,
  hostResourcesSlot,
  admissionSlot,
}: Pick<
  SettingsSurfaceProps,
  | "diagnostics"
  | "backupActions"
  | "hostResourcesSlot"
  | "admissionSlot"
  | "onCopyDiagnostics"
  | "diagnosticsCopied"
  | "onOpenLogs"
  | "onClearCache"
  | "onReclaimDatabase"
  | "onOpenLicenses"
>) {
  const [localCopied, setLocalCopied] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);
  const isCopied = diagnosticsCopied ?? localCopied;
  const telemetryRows =
    diagnostics.telemetryMetrics ??
    diagnostics.extraMetrics?.filter((r) => r.id !== "app-version-and-licenses") ??
    [];
  const storageRows = [
    [
      "sqlite",
      <T key="sqlite">SQLite database</T>,
      diagnostics.sqliteSizeLabel,
      diagnostics.sqlitePath,
    ],
    ["cache", <T key="cache">Media cache</T>, diagnostics.cacheSizeLabel, undefined],
    ["logs", <T key="logs">Logs</T>, diagnostics.logsSizeLabel, undefined],
  ] as const;

  return (
    <>
      <AboutUpdatesSection
        appVersion={diagnostics.appVersion}
        serverVersion={diagnostics.serverVersion}
      />

      <SettingsGroup title={<T>Diagnostics</T>}>
        <SettingsActionRow
          label={<T>Diagnostic summary</T>}
          description={
            <T>
              Copies runtime versions, SQLite path, storage sizes, providers, and health status.
            </T>
          }
          variant={isCopied ? "secondary" : "ghost-muted"}
          disabled={!onCopyDiagnostics}
          icon={
            isCopied ? (
              <Check size={13} weight="regular" aria-hidden="true" />
            ) : (
              <Copy size={13} weight="regular" aria-hidden="true" />
            )
          }
          actionLabel={isCopied ? <T>Copied</T> : <T>Copy diagnostics</T>}
          onAction={() => {
            onCopyDiagnostics?.();
            if (diagnosticsCopied === undefined) {
              setLocalCopied(true);
              setTimeout(() => setLocalCopied(false), 2000);
            }
          }}
        />
        <SettingsActionRow
          rowKey="logs-path"
          label={<T>Application logs</T>}
          description={
            diagnostics.logsDirectoryPath ? (
              <span data-slot="settings-mono-value">{diagnostics.logsDirectoryPath}</span>
            ) : (
              <T>Opens the local log directory on this host.</T>
            )
          }
          variant="ghost-muted"
          disabled={!onOpenLogs}
          icon={<ArrowSquareOut size={13} weight="regular" aria-hidden="true" />}
          actionLabel={<T>Open logs</T>}
          onAction={onOpenLogs}
        />
      </SettingsGroup>

      <SettingsGroup
        title={<T>Local storage</T>}
        action={
          onClearCache || (onReclaimDatabase && diagnostics.canReclaimDatabase) ? (
            <div data-slot="settings-inline-actions">
              {onReclaimDatabase && diagnostics.canReclaimDatabase ? (
                <Button size="xs" variant="secondary" onClick={onReclaimDatabase}>
                  <T>Reclaim space</T>
                </Button>
              ) : null}
              {onClearCache ? (
                <Button size="xs" variant="ghost-muted" onClick={onClearCache}>
                  <T>Clear cache</T>
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        {storageRows.map(([k, label, sizeLabel, detail]) => (
          <FormRow
            key={k}
            label={label}
            description={detail ? <span data-slot="settings-mono-value">{detail}</span> : undefined}
            control={<span data-slot="settings-mono-value">{sizeLabel}</span>}
          />
        ))}
      </SettingsGroup>

      {telemetryRows.length > 0 ? (
        <SettingsGroup title={<T>Host telemetry</T>}>
          {telemetryRows.map((mEntry) => (
            <FormRow
              key={mEntry.id}
              label={mEntry.label}
              description={mEntry.detail}
              control={<span data-slot="settings-mono-value">{mEntry.sizeLabel}</span>}
            />
          ))}
        </SettingsGroup>
      ) : null}

      {admissionSlot}
      {hostResourcesSlot}

      <SettingsGroup title={<T>About & licenses</T>}>
        <SettingsActionRow
          label={<T>Open-source licenses</T>}
          description={<T>Inspect third-party packages and license notices bundled with Exodus.</T>}
          icon={<BookOpen size={13} weight="regular" aria-hidden="true" />}
          actionLabel={<T>Open-Source Licenses</T>}
          onAction={() => (onOpenLicenses ? onOpenLicenses() : setLicensesOpen(true))}
        />
      </SettingsGroup>

      {!onOpenLicenses ? (
        <OpenSourceLicensesDialog open={licensesOpen} onOpenChange={setLicensesOpen} />
      ) : null}
    </>
  );
}
