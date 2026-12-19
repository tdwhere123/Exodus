import { T } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { ArrowSquareOut, BookOpen, Check, Copy } from "~/ui/icons";
import { SettingsActionRow, SettingsGroup } from "../fields/SettingsFields";
import { OpenSourceLicensesDialog } from "../OpenSourceLicensesDialog";
import type { SettingsSurfaceProps } from "../settingsSurfaceProps";

import { AboutUpdatesSection } from "./AboutUpdatesSection";
import "../settings.css";

export function DiagnosticsSettingsSection({
  diagnostics,
  onCopyDiagnostics,
  diagnosticsCopied,
  onOpenLogs,
  onOpenLicenses,
  hostResourcesSlot,
  admissionSlot,
}: Pick<
  SettingsSurfaceProps,
  | "diagnostics"
  | "hostResourcesSlot"
  | "admissionSlot"
  | "onCopyDiagnostics"
  | "diagnosticsCopied"
  | "onOpenLogs"
  | "onOpenLicenses"
>) {
  const [localCopied, setLocalCopied] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);
  const isCopied = diagnosticsCopied ?? localCopied;
  const telemetryRows =
    diagnostics.telemetryMetrics ??
    diagnostics.extraMetrics?.filter((r) => r.id !== "app-version-and-licenses") ??
    [];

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
          label={
            <>
              <T>Application logs</T>{" "}
              <span className="text-(--ex-text-muted)">{diagnostics.logsSizeLabel}</span>
            </>
          }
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
