import { AuthDiagnosticsReadScope, AuthEnvironmentMaintainScope } from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { T, useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { exodusStreams } from "~/environments/exodus";
import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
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
  HOST_RESOURCE_HISTORY_BUCKET_MS,
  HOST_RESOURCE_HISTORY_WINDOW_MS,
  mapHostResourcePanel,
  shouldMountHostResourceLive,
  type HostAlertRow,
  type HostProcessSampleInput,
  type HostResourcePanelModel,
  type HostResourceSeriesInput,
} from "../connected/diagnosticsProjection";
import { UNKNOWN_METRIC } from "../settingsTypes";
import { HostRssHistoryChart } from "./HostRssHistoryChart";
import { MeasuredSparkline } from "./MeasuredSparkline";

const HISTORY_INPUT = {
  windowMs: HOST_RESOURCE_HISTORY_WINDOW_MS,
  bucketMs: HOST_RESOURCE_HISTORY_BUCKET_MS,
} as const;
const METRICS_CLS =
  "inline-flex items-center gap-2.5 font-mono text-(length:--ex-text-caption) text-(--ex-text) tabular-nums";
const ALERT_LABELS: Record<HostAlertRow["kind"], ReactNode> = {
  oom: <T>Out of memory</T>,
  pressure: <T>Memory pressure</T>,
  workspace_conflict: <T>Workspace conflict</T>,
  other: <T>Notice</T>,
};
const metric = (v: number | null, fmt: (n: number) => string) =>
  v === null ? UNKNOWN_METRIC : fmt(v);
const pct = (v: number) => `${v.toFixed(1)}%`;

const StateSection = (p: {
  title: ReactNode;
  description?: ReactNode;
  banner?: ReactNode;
  action?: ReactNode;
  ready: boolean;
  emptyLabel: ReactNode;
  emptyDesc?: ReactNode;
  rows: ReactNode;
}) => (
  <FormSection title={p.title} description={p.description} action={p.action}>
    {p.banner}
    <InsetGroup>
      {p.ready ? p.rows : <FormRow label={p.emptyLabel} description={p.emptyDesc} />}
    </InsetGroup>
  </FormSection>
);

const ChartBlock = (p: {
  title: ReactNode;
  values: ReadonlyArray<number | null>;
  ariaLabel: string;
}) => (
  <div className="flex min-w-0 flex-col gap-1.5">
    <span className="text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)">
      {p.title}
    </span>
    <MeasuredSparkline values={p.values} label={p.ariaLabel} />
  </div>
);

export function HostResourcePanelView({
  model,
  onRetry,
  onRefreshHistory,
  onReadProcesses,
  onConfirmSignal,
  signalError,
  historyPending = false,
  processRequest = "settled",
}: {
  readonly model: HostResourcePanelModel;
  readonly onRetry?: (() => void) | undefined;
  readonly onRefreshHistory?: () => void;
  readonly onReadProcesses?: () => void;
  readonly onConfirmSignal?: ((process: HostProcessSampleInput) => void) | undefined;
  readonly signalError?: string | null | undefined;
  readonly historyPending?: boolean;
  readonly processRequest?: "idle" | "pending" | "settled";
}) {
  const gt = useGT();
  const [pending, setPending] = useState<HostProcessSampleInput | null>(null);
  const localRoots = model.botShareState === "local-roots";

  return (
    <div data-slot="host-resource-live">
      <StateSection
        title={<T>Operational alerts</T>}
        ready={model.alertState === "ready"}
        emptyLabel={
          model.alertState === "unknown" ? (
            <T>Operational alerts are unknown</T>
          ) : (
            <T>No operational alerts</T>
          )
        }
        rows={model.alerts.map((a) => (
          <FormRow
            key={a.id}
            label={ALERT_LABELS[a.kind] ?? ALERT_LABELS.other}
            description={a.summary}
            control={<span data-slot="settings-mono-value">{a.occurredAtLabel}</span>}
          />
        ))}
      />

      <StateSection
        title={<T>Admission queue</T>}
        ready={model.queueState === "ready"}
        emptyLabel={
          model.queueState === "unknown" ? (
            <T>Admission queue is unknown</T>
          ) : (
            <T>No operations are waiting</T>
          )
        }
        rows={model.queue.map((op) => (
          <FormRow
            key={op.id}
            label={op.botLabel ?? UNKNOWN_METRIC}
            description={[op.phase, op.waitReason].filter(Boolean).join(" · ")}
            control={
              <span data-slot="settings-mono-value">
                {op.queuePosition === null
                  ? UNKNOWN_METRIC
                  : gt("Queue {position}", { position: String(op.queuePosition) })}
              </span>
            }
          />
        ))}
      />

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
          onRefreshHistory ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={onRefreshHistory}
              disabled={historyPending}
            >
              <T>Refresh history</T>
            </Button>
          ) : undefined
        }
      >
        {model.historyState !== "ready" ? (
          <InsetGroup>
            <FormRow
              label={
                historyPending ? (
                  <T>Reading process history…</T>
                ) : model.historyState === "unknown" ? (
                  <T>Telemetry history is unknown</T>
                ) : (
                  <T>No telemetry samples yet</T>
                )
              }
              description={
                historyPending ? undefined : model.historyState === "unknown" ? (
                  <T>
                    Absent hardware and a failed sample stay unknown. They are not shown as zero.
                  </T>
                ) : (
                  <T>The host did not return any memory or CPU samples in this window.</T>
                )
              }
              control={
                model.historyState === "unknown" && !historyPending && onRetry ? (
                  <Button size="xs" variant="ghost-muted" onClick={onRetry}>
                    <T>Retry telemetry</T>
                  </Button>
                ) : undefined
              }
            />
          </InsetGroup>
        ) : (
          <div className="grid gap-3">
            {model.rssHistory ? (
              <HostRssHistoryChart key={model.historySource} history={model.rssHistory} />
            ) : null}
            <ChartBlock title={<T>CPU</T>} values={model.cpuSeries} ariaLabel={gt("CPU history")} />
          </div>
        )}
        <p className="m-0 text-(length:--ex-text-caption) text-(--ex-text-muted)">
          <T>Effective Host memory headroom has no history here. Process RSS is not free memory.</T>
        </p>
      </FormSection>

      <StateSection
        title={<T>Processes</T>}
        action={
          onReadProcesses ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={onReadProcesses}
              disabled={processRequest === "pending"}
            >
              <T>Read processes</T>
            </Button>
          ) : undefined
        }
        ready={model.processState === "ready"}
        emptyLabel={
          processRequest === "idle" ? (
            <T>The process list is sampled only when you request it.</T>
          ) : processRequest === "pending" ? (
            <T>Reading processes…</T>
          ) : model.processState === "unknown" ? (
            <T>Process sample is unknown</T>
          ) : (
            <T>No processes in this sample</T>
          )
        }
        banner={
          signalError ? (
            <div
              role="alert"
              className="mb-3.5 flex items-center justify-between gap-3 rounded-(--ex-radius-card) bg-(--ex-diff-del-bg) px-3.5 py-2.5 text-(--ex-error)"
              data-slot="settings-inline-error-banner"
            >
              <span data-slot="settings-state-description">{signalError}</span>
            </div>
          ) : undefined
        }
        rows={model.processes.map((proc) => (
          <FormRow
            key={proc.pid}
            label={proc.command || gt("Process {pid}", { pid: String(proc.pid) })}
            description={gt("PID {pid} · depth {depth}", {
              pid: String(proc.pid),
              depth: String(proc.depth),
            })}
            control={
              <span className={METRICS_CLS}>
                <span>{metric(proc.cpuPercent, pct)}</span>
                <span>{metric(proc.rssBytes, formatBytes)}</span>
                {proc.signalable && onConfirmSignal ? (
                  <Button size="xs" variant="ghost-muted" onClick={() => setPending(proc)}>
                    <T>Interrupt</T>
                  </Button>
                ) : null}
              </span>
            }
          />
        ))}
      />

      <StateSection
        title={localRoots ? <T>Local Pi root processes</T> : <T>Bot share</T>}
        description={
          localRoots ? (
            <T>
              Only the measured root of each local Pi session is shown. Child processes, workers and
              remote sessions are not included.
            </T>
          ) : undefined
        }
        ready={localRoots}
        emptyLabel={<T>Bot CPU and memory share is unknown</T>}
        emptyDesc={
          <T>
            Process measurements are not linked to a verified Bot owner. Per-Bot tokens are shown
            separately in Usage.
          </T>
        }
        rows={model.localPiRoots?.map((root) => (
          <FormRow
            key={root.pid}
            label={root.botLabel}
            description={gt("PID {pid}", { pid: String(root.pid) })}
            control={
              <span className={METRICS_CLS}>
                <span>{gt("CPU {value}", { value: metric(root.cpuPercent, pct) })}</span>
                <span>{gt("RSS {value}", { value: metric(root.rssBytes, formatBytes) })}</span>
              </span>
            }
          />
        ))}
      />

      <AlertDialog open={pending !== null} onOpenChange={(next) => !next && setPending(null)}>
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
              {gt("Cancel")}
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

const historyInput = (
  h:
    | (Omit<HostResourceSeriesInput, "nativeStatus"> & {
        readonly health?: { readonly native: { readonly status: string } };
      })
    | null,
): HostResourceSeriesInput | null =>
  h
    ? {
        readAt: h.readAt,
        windowMs: h.windowMs,
        bucketMs: h.bucketMs,
        retainedSampleCount: h.retainedSampleCount,
        nativeStatus: h.health?.native.status ?? null,
        buckets: h.buckets,
      }
    : null;

function HostResourceLive({
  environmentId,
  botNames,
  runBotIds,
  canMaintain,
}: {
  environmentId: EnvironmentId;
  botNames: ReadonlyMap<string, string>;
  runBotIds: ReadonlyMap<string, string>;
  canMaintain: boolean;
}) {
  const gt = useGT();
  const histQ = useEnvironmentQuery(
    serverEnvironment.resourceTelemetryHistory({ environmentId, input: HISTORY_INPUT }),
  );
  const procHistQ = useEnvironmentQuery(
    serverEnvironment.processResourceHistory({ environmentId, input: HISTORY_INPUT }),
  );
  const [processesRequested, setProcessesRequested] = useState(false);
  const procQ = useEnvironmentQuery(
    processesRequested ? serverEnvironment.processDiagnostics({ environmentId, input: {} }) : null,
  );
  // The snapshot reads existing admission state without retaining Host polling.
  const admissionQ = useEnvironmentQuery(
    exodusStreams.physicalResourceSnapshotQuery({ environmentId, input: {} }),
  );
  const retry = useAtomCommand(serverEnvironment.retryResourceTelemetry, { reportFailure: false });
  const signal = useAtomCommand(serverEnvironment.signalProcess, { reportFailure: false });
  const [signalError, setSignalError] = useState<string | null>(null);

  const diag = procQ.data;
  const admission = admissionQ.error === null ? admissionQ.data : null;
  const diagFailed = procQ.error !== null || Option.isSome(diag?.error ?? Option.none());
  const model = mapHostResourcePanel({
    telemetryHistory: historyInput(histQ.data),
    telemetryHistoryFailed: histQ.error !== null,
    processHistory: historyInput(procHistQ.data),
    processHistoryFailed:
      procHistQ.error !== null || Option.isSome(procHistQ.data?.error ?? Option.none()),
    processSamples:
      diag && !diagFailed
        ? diag.processes.map(({ pid, startTimeMs, command, cpuPercent, rssBytes, depth }) => ({
            pid,
            startTimeMs,
            command,
            cpuPercent,
            rssBytes,
            depth,
            signalable: pid !== diag.serverPid,
          }))
        : null,
    localPiRoots: procQ.error === null ? diag?.localPiRoots : undefined,
    processSamplesFailed: diagFailed || (procQ.isPending && diag === null),
    admissionStatus: admission === null ? "idle" : "ready",
    operations:
      admission?.operations.map((op) => ({
        operationId: op.operationId,
        phase: op.phase,
        waitReason: op.waitReason,
        queuePosition: op.queuePosition,
        runId: op.executionRef?.runId ?? null,
      })) ?? [],
    notices:
      admission?.notices.map(({ noticeId, kind, summary, occurredAt }) => ({
        noticeId,
        kind,
        summary,
        occurredAt,
      })) ?? null,
    botNames,
    runBotIds,
  });

  const refreshHistory = () => {
    histQ.refresh();
    procHistQ.refresh();
    admissionQ.refresh();
  };

  return (
    <HostResourcePanelView
      model={model}
      signalError={signalError}
      historyPending={histQ.isPending || procHistQ.isPending}
      processRequest={!processesRequested ? "idle" : procQ.isPending ? "pending" : "settled"}
      onRefreshHistory={refreshHistory}
      onRetry={() => void retry({ environmentId, input: {} }).then(refreshHistory)}
      onReadProcesses={() => (processesRequested ? procQ.refresh() : setProcessesRequested(true))}
      onConfirmSignal={
        canMaintain
          ? (proc) => {
              if (proc.startTimeMs === null) return;
              setSignalError(null);
              void signal({
                environmentId,
                input: { pid: proc.pid, startTimeMs: proc.startTimeMs, signal: "SIGINT" },
              }).then((res) => {
                if (res._tag !== "Success" || res.value.signaled !== true) {
                  return setSignalError(
                    res._tag === "Success" && Option.isSome(res.value.message)
                      ? res.value.message.value
                      : gt("Could not signal the process."),
                  );
                }
                procQ.refresh();
              });
            }
          : undefined
      }
    />
  );
}

function HostResourceAccess(props: Omit<Parameters<typeof HostResourceLive>[0], "canMaintain">) {
  const enabled = useEnvironmentScope(props.environmentId, AuthDiagnosticsReadScope);
  const canMaintain = useEnvironmentScope(props.environmentId, AuthEnvironmentMaintainScope);
  return enabled ? (
    <HostResourceLive {...props} canMaintain={canMaintain} />
  ) : (
    <FormRow label={<T>A connected session with diagnostics access is required.</T>} />
  );
}

export function HostResourcePanel(p: {
  environmentId: EnvironmentId | null;
  botNames: ReadonlyMap<string, string>;
  runBotIds: ReadonlyMap<string, string>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <FormSection
      title={<T>Host resources</T>}
      description={
        <T>Read recent recordings on demand. Opening this panel does not start live sampling.</T>
      }
      action={
        <Button
          size="xs"
          variant="secondary"
          aria-pressed={open}
          onClick={() => setOpen((c) => !c)}
        >
          {open ? <T>Close host resources</T> : <T>Open host resources</T>}
        </Button>
      }
    >
      {open && p.environmentId === null ? (
        <InsetGroup>
          <FormRow
            label={<T>Host resources are unavailable until this workspace is connected.</T>}
          />
        </InsetGroup>
      ) : null}
      {shouldMountHostResourceLive(open, p.environmentId) && p.environmentId !== null ? (
        <HostResourceAccess
          key={p.environmentId}
          environmentId={p.environmentId}
          botNames={p.botNames}
          runBotIds={p.runBotIds}
        />
      ) : null}
    </FormSection>
  );
}
