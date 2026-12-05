import { T, Var } from "gt-react";
import { useState, type ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { ArrowSquareOut, BookOpen, Check, Copy } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { OpenSourceLicensesDialog } from "../OpenSourceLicensesDialog";
import type { DiagnosticsSettingsData } from "../settingsTypes";
import "../settings.css";

export interface DiagnosticsSettingsSectionProps {
  readonly diagnostics: DiagnosticsSettingsData;
  readonly onCopyDiagnostics?: () => void;
  readonly diagnosticsCopied?: boolean | undefined;
  readonly onOpenLogs?: () => void;
  readonly onClearCache?: () => void;
  readonly onReclaimDatabase?: (() => void) | undefined;
  readonly onOpenLicenses?: (() => void) | undefined;
  readonly hostResourcesSlot?: ReactNode | undefined;
  readonly admissionSlot?: ReactNode | undefined;
}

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
}: DiagnosticsSettingsSectionProps) {
  const [localCopied, setLocalCopied] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);

  const isCopied = diagnosticsCopied ?? localCopied;

  const handleCopy = () => {
    onCopyDiagnostics?.();
    if (diagnosticsCopied === undefined) {
      setLocalCopied(true);
      setTimeout(() => setLocalCopied(false), 2000);
    }
  };

  const telemetryRows =
    diagnostics.telemetryMetrics ??
    diagnostics.extraMetrics?.filter((row) => row.id !== "app-version-and-licenses") ??
    [];
  const licenseRow = diagnostics.extraMetrics?.find((row) => row.id === "app-version-and-licenses");

  return (
    <>
      <FormSection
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
        <InsetGroup>
          <FormRow
            label={<T>SQLite database</T>}
            description={<span data-slot="settings-mono-value">{diagnostics.sqlitePath}</span>}
            control={<span data-slot="settings-mono-value">{diagnostics.sqliteSizeLabel}</span>}
          />
          <FormRow
            label={<T>Media cache</T>}
            control={<span data-slot="settings-mono-value">{diagnostics.cacheSizeLabel}</span>}
          />
          <FormRow
            label={<T>Logs</T>}
            description={
              diagnostics.logsDirectoryPath ? (
                <span data-slot="settings-mono-value">{diagnostics.logsDirectoryPath}</span>
              ) : undefined
            }
            control={<span data-slot="settings-mono-value">{diagnostics.logsSizeLabel}</span>}
          />
        </InsetGroup>
      </FormSection>

      {telemetryRows.length > 0 ? (
        <FormSection title={<T>Host telemetry</T>}>
          <InsetGroup>
            {telemetryRows.map((metric) => (
              <FormRow
                key={metric.id}
                label={metric.label}
                description={metric.detail}
                control={<span data-slot="settings-mono-value">{metric.sizeLabel}</span>}
              />
            ))}
          </InsetGroup>
        </FormSection>
      ) : null}

      {admissionSlot}
      {hostResourcesSlot}

      <FormSection title={<T>Diagnostics</T>}>
        <InsetGroup>
          <FormRow
            label={<T>Diagnostic summary</T>}
            description={
              <T>
                Copies runtime versions, SQLite path, storage sizes, providers, and health status.
              </T>
            }
            control={
              <Button
                size="xs"
                variant={isCopied ? "secondary" : "ghost-muted"}
                disabled={!onCopyDiagnostics}
                onClick={handleCopy}
              >
                {isCopied ? (
                  <>
                    <Check size={13} weight="regular" aria-hidden="true" />
                    <T>Copied</T>
                  </>
                ) : (
                  <>
                    <Copy size={13} weight="regular" aria-hidden="true" />
                    <T>Copy diagnostics</T>
                  </>
                )}
              </Button>
            }
          />
          <FormRow
            label={<T>Application logs</T>}
            description={
              diagnostics.logsDirectoryPath ? (
                <span data-slot="settings-mono-value">{diagnostics.logsDirectoryPath}</span>
              ) : (
                <T>Opens the local log directory on this host.</T>
              )
            }
            control={
              <Button size="xs" variant="ghost-muted" disabled={!onOpenLogs} onClick={onOpenLogs}>
                <ArrowSquareOut size={13} weight="regular" aria-hidden="true" />
                <T>Open logs</T>
              </Button>
            }
          />
        </InsetGroup>
      </FormSection>

      <FormSection title={<T>About & licenses</T>}>
        <InsetGroup>
          <FormRow
            label={licenseRow?.label ?? <T>Version & Open-Source Licenses</T>}
            description={
              diagnostics.serverVersion ? (
                <T>
                  Server <Var>{diagnostics.serverVersion}</Var>
                </T>
              ) : (
                licenseRow?.detail
              )
            }
            control={
              <span data-slot="settings-mono-value">
                {licenseRow?.sizeLabel ??
                  [diagnostics.appDisplayName, diagnostics.appVersion].filter(Boolean).join(" ")}
              </span>
            }
          />
          <FormRow
            label={<T>Open-source licenses</T>}
            description={
              <T>Inspect third-party packages and license notices bundled with Exodus.</T>
            }
            control={
              <Button
                size="xs"
                variant="secondary"
                onClick={() => {
                  if (onOpenLicenses) {
                    onOpenLicenses();
                  } else {
                    setLicensesOpen(true);
                  }
                }}
              >
                <BookOpen size={13} weight="regular" aria-hidden="true" />
                <T>Open-Source Licenses</T>
              </Button>
            }
          />
        </InsetGroup>
      </FormSection>

      {!onOpenLicenses ? (
        <OpenSourceLicensesDialog open={licensesOpen} onOpenChange={setLicensesOpen} />
      ) : null}
    </>
  );
}
