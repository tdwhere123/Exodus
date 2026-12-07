import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useExodusPhysicalResource } from "~/state/exodus";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatBytes } from "~/ui/formatBytes";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/ui/overlays/alert-dialog";
import { Button } from "~/ui/primitives/button";
import {
  UNKNOWN_METRIC,
} from "../settingsTypes";
import {
  HOST_RESOURCE_HISTORY_BUCKET_MS,
  HOST_RESOURCE_HISTORY_WINDOW_MS,
  mapHostResourcePanel,
  shouldMountHostResourceLive,
  type HostAlertRow,
  type HostProcessSampleInput,
  type HostResourcePanelModel,
  type HostResourceSeriesInput,
} from "../connected/diagnosticsProjection";
import { MeasuredSparkline } from "./MeasuredSparkline";

const HISTORY_INPUT = {
  windowMs: HOST_RESOURCE_HISTORY_WINDOW_MS,
  bucketMs: HOST_RESOURCE_HISTORY_BUCKET_MS,
} as const;

function alertLabel(kind: HostAlertRow["kind"]) {
  switch (kind) {
    case "oom":
      return <T>Out of memory</T>;
    case "pressure":
      return <T>Memory pressure</T>;
    case "workspace_conflict":
      return <T>Workspace conflict</T>;
    case "other":
      return <T>Notice</T>;
  }
}

function metricText(value: number | null, format: (value: number) => string): string {
  return value === null ? UNKNOWN_METRIC : format(value);
}

export function HostResourcePanelView({
  model,
  onRetry,
  onConfirmSignal,
  signalError,
}: {
  readonly model: HostResourcePanelModel;
  readonly onRetry?: (() => void) | undefined;
  readonly onConfirmSignal?: ((process: HostProcessSampleInput) => void) | undefined;
  readonly signalError?: string | null | undefined;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<HostProcessSampleInput | null>(null);

  return (
    <div data-slot="host-resource-live">
      <FormSection
        title={<T>Process resource history</T>}
        description={
          model.historySource === "backend-processes" ? (
            <T>Backend processes only, not the whole host.</T>
          ) : model.historySource === "tracked-processes" ? (
            <T>Tracked Exodus processes only, not the whole host.</T>
          ) : undefined
        }
        action={
          onRetry ? (
            <Button size="xs" variant="ghost-muted" onClick={onRetry}>
              <T>Retry telemetry</T>
            </Button>
          ) : undefined
        }
      >
        {model.historyState === "unknown" ? (
          <InsetGroup>
            <FormRow
              label={<T>Telemetry history is unknown</T>}
              description={
                <T>Absent hardware and a failed sample stay unknown. They are not shown as zero.</T>
              }
            />
          </InsetGroup>
        ) : model.historyState === "empty" ? (
          <InsetGroup>
            <FormRow
              label={<T>No telemetry samples yet</T>}
              description={<T>The host has not retained a memory or CPU sample in this window.</T>}
            />
          </InsetGroup>
        ) : (
          <div data-slot="host-resource-charts">
            <div data-slot="host-resource-chart">
              <span data-slot="usage-summary-label">
                <T>CPU</T>
              </span>
              <MeasuredSparkline values={model.cpuSeries} label={gt("CPU history")} />
            </div>
            <div data-slot="host-resource-chart">
              <span data-slot="usage-summary-label">
                <T>Peak resident memory (RSS)</T>
              </span>
              <MeasuredSparkline
                values={model.memorySeries}
                label={gt("Peak resident memory history")}
              />
            </div>
          </div>
        )}
      </FormSection>

      <FormSection title={<T>Processes</T>}>
        {signalError ? (
          <div role="alert" data-slot="settings-inline-error-banner">
            <span data-slot="settings-state-description">{signalError}</span>
          </div>
        ) : null}
        {model.processState === "unknown" ? (
          <InsetGroup>
            <FormRow label={<T>Process sample is unknown</T>} />
          </InsetGroup>
        ) : model.processState === "empty" ? (
          <InsetGroup>
            <FormRow label={<T>No processes in this sample</T>} />
          </InsetGroup>
        ) : (
          <InsetGroup>
            {model.processes.map((process) => (
              <FormRow
                key={process.pid}
                label={process.command || gt("Process {pid}", { pid: String(process.pid) })}
                description={gt("PID {pid} · depth {depth}", {
                  pid: String(process.pid),
                  depth: String(process.depth),
                })}
                control={
                  <span data-slot="host-process-metrics">
                    <span>{metricText(process.cpuPercent, (value) => `${value.toFixed(1)}%`)}</span>
                    <span>{metricText(process.rssBytes, formatBytes)}</span>
                    {process.signalable && onConfirmSignal ? (
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => setPending(process)}
                      >
                        <T>Interrupt</T>
                      </Button>
                    ) : null}
                  </span>
                }
              />
            ))}
          </InsetGroup>
        )}
      </FormSection>

      {model.botShareState === "local-roots" ? (
        <FormSection
          title={<T>Local Pi root processes</T>}
          description={
            <T>
              Only the measured root of each local Pi session is shown. Child processes, workers and
              remote sessions are not included.
            </T>
          }
        >
          <InsetGroup>
            {model.localPiRoots?.map((root) => (
              <FormRow
                key={root.pid}
                label={root.botLabel}
                description={gt("PID {pid}", { pid: String(root.pid) })}
                control={
                  <span data-slot="host-process-metrics">
                    <span>
                      {gt("CPU {value}", {
                        value: metricText(root.cpuPercent, (cpu) => `${cpu.toFixed(1)}%`),
                      })}
                    </span>
                    <span>
                      {gt("RSS {value}", { value: metricText(root.rssBytes, formatBytes) })}
                    </span>
                  </span>
                }
              />
            ))}
          </InsetGroup>
        </FormSection>
      ) : (
        <FormSection title={<T>Bot share</T>}>
          <InsetGroup>
            <FormRow
              label={<T>Bot CPU and memory share is unknown</T>}
              description={
                <T>
                  Process measurements are not linked to a verified Bot owner. Per-Bot tokens are
                  shown separately in Usage.
                </T>
              }
            />
          </InsetGroup>
        </FormSection>
      )}

      <FormSection title={<T>Admission queue</T>}>
        {model.queueState === "unknown" ? (
          <InsetGroup>
            <FormRow label={<T>Admission queue is unknown</T>} />
          </InsetGroup>
        ) : model.queueState === "empty" ? (
          <InsetGroup>
            <FormRow label={<T>No operations are waiting</T>} />
          </InsetGroup>
        ) : (
          <InsetGroup>
            {model.queue.map((operation) => (
              <FormRow
                key={operation.id}
                label={operation.botLabel ?? UNKNOWN_METRIC}
                description={[operation.phase, operation.waitReason].filter(Boolean).join(" · ")}
                control={
                  <span data-slot="settings-mono-value">
                    {operation.queuePosition === null
                      ? UNKNOWN_METRIC
                      : gt("Queue {position}", { position: String(operation.queuePosition) })}
                  </span>
                }
              />
            ))}
          </InsetGroup>
        )}
      </FormSection>

      <FormSection title={<T>Operational alerts</T>}>
        {model.alertState === "unknown" ? (
          <InsetGroup>
            <FormRow label={<T>Operational alerts are unknown</T>} />
          </InsetGroup>
        ) : model.alertState === "empty" ? (
          <InsetGroup>
            <FormRow label={<T>No operational alerts</T>} />
          </InsetGroup>
        ) : (
          <InsetGroup>
            {model.alerts.map((alert) => (
              <FormRow
                key={alert.id}
                label={alertLabel(alert.kind)}
                description={alert.summary}
                control={<span data-slot="settings-mono-value">{alert.occurredAtLabel}</span>}
              />
            ))}
          </InsetGroup>
        )}
      </FormSection>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setPending(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {gt("Interrupt process {pid}?", { pid: pending ? String(pending.pid) : "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {gt("This sends SIGINT to {command}. The process stops only after you confirm.", {
                command: pending?.command || gt("this process"),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (!pending) return;
                const target = pending;
                setPending(null);
                onConfirmSignal?.(target);
              }}
            >
              <T>Send SIGINT</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function historyInput(
  history: {
    readonly retainedSampleCount: number;
    readonly buckets: ReadonlyArray<{
      readonly startedAt: HostResourceSeriesInput["buckets"][number]["startedAt"];
      readonly sampleCount?: number;
      readonly avgCpuPercent: number;
      readonly maxRssBytes: number;
    }>;
    readonly health?: { readonly native: { readonly status: string } } | undefined;
  } | null,
): HostResourceSeriesInput | null {
  if (!history) return null;
  return {
    retainedSampleCount: history.retainedSampleCount,
    nativeStatus: history.health?.native.status ?? null,
    buckets: history.buckets,
  };
}

function HostResourceLive({
  environmentId,
  botNames,
  runBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly botNames: ReadonlyMap<string, string>;
  readonly runBotIds: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const historyQuery = useEnvironmentQuery(
    serverEnvironment.resourceTelemetryHistory({ environmentId, input: HISTORY_INPUT }),
  );
  const processHistoryQuery = useEnvironmentQuery(
    serverEnvironment.processResourceHistory({ environmentId, input: HISTORY_INPUT }),
  );
  const processQuery = useEnvironmentQuery(
    serverEnvironment.processDiagnostics({ environmentId, input: {} }),
  );
  const physical = useExodusPhysicalResource(environmentId);
  const retryTelemetry = useAtomCommand(serverEnvironment.retryResourceTelemetry, {
    reportFailure: false,
  });
  const signalProcess = useAtomCommand(serverEnvironment.signalProcess, { reportFailure: false });
  const [signalError, setSignalError] = useState<string | null>(null);

  const diagnostics = processQuery.data;
  const diagnosticsFailed = processQuery.error !== null || Option.isSome(diagnostics?.error ?? Option.none());
  const processSamples =
    diagnostics && !diagnosticsFailed
      ? diagnostics.processes.map((process) => ({
          pid: process.pid,
          startTimeMs: process.startTimeMs,
          command: process.command,
          cpuPercent: process.cpuPercent,
          rssBytes: process.rssBytes,
          depth: process.depth,
          signalable: process.pid !== diagnostics.serverPid,
        }))
      : null;

  const admission = physical.admission;
  const snapshot = admission.state;
  const model = mapHostResourcePanel({
    telemetryHistory: historyInput(historyQuery.data),
    telemetryHistoryFailed: historyQuery.error !== null,
    processHistory: historyInput(processHistoryQuery.data),
    processHistoryFailed: processHistoryQuery.error !== null || Option.isSome(processHistoryQuery.data?.error ?? Option.none()),
    processSamples,
    localPiRoots: processQuery.error === null ? diagnostics?.localPiRoots : undefined,
    processSamplesFailed: diagnosticsFailed || (processQuery.isPending && diagnostics === null),
    admissionStatus: admission.status,
    operations:
      snapshot?.operations.map((operation) => ({
        operationId: operation.operationId,
        phase: operation.phase,
        waitReason: operation.waitReason,
        queuePosition: operation.queuePosition,
        runId: operation.executionRef?.runId ?? null,
      })) ?? [],
    notices:
      snapshot?.notices.map((notice) => ({
        noticeId: notice.noticeId,
        kind: notice.kind,
        summary: notice.summary,
        occurredAt: notice.occurredAt,
      })) ?? null,
    botNames,
    runBotIds,
  });

  const refresh = () => {
    historyQuery.refresh();
    processHistoryQuery.refresh();
    processQuery.refresh();
  };

  return (
    <HostResourcePanelView
      model={model}
      signalError={signalError}
      onRetry={() => {
        void retryTelemetry({ environmentId, input: {} }).then(() => refresh());
      }}
      onConfirmSignal={(process) => {
        if (process.startTimeMs === null) return;
        setSignalError(null);
        void signalProcess({
          environmentId,
          input: { pid: process.pid, startTimeMs: process.startTimeMs, signal: "SIGINT" },
        }).then((result) => {
          if (result._tag !== "Success" || result.value.signaled !== true) {
            const message =
              result._tag === "Success" && Option.isSome(result.value.message)
                ? result.value.message.value
                : gt("Could not signal the process.");
            setSignalError(message);
            return;
          }
          refresh();
        });
      }}
    />
  );
}

export function HostResourcePanel({
  environmentId,
  botNames,
  runBotIds,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly botNames: ReadonlyMap<string, string>;
  readonly runBotIds: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const live = shouldMountHostResourceLive(open, environmentId);

  return (
    <FormSection
      title={<T>Host resources</T>}
      description={
        <T>Telemetry history and process controls load only while this panel is open.</T>
      }
      action={
        <Button
          size="xs"
          variant="secondary"
          aria-pressed={open}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? <T>Close host resources</T> : <T>Open host resources</T>}
        </Button>
      }
    >
      {open && environmentId === null ? (
        <InsetGroup>
          <FormRow label={<T>Host resources are unavailable until this workspace is connected.</T>} />
        </InsetGroup>
      ) : null}
      {live && environmentId !== null ? (
        <HostResourceLive
          key={environmentId}
          environmentId={environmentId}
          botNames={botNames}
          runBotIds={runBotIds}
        />
      ) : null}
    </FormSection>
  );
}
