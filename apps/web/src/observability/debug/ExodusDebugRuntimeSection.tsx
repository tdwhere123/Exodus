/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug UI intentionally stays untranslated English */
import type { ForkMode, SegmentRestartMode } from "@exodus/contracts/conversation";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Toggle, ToggleGroup } from "~/ui/primitives/toggle-group";
import type { DebugEvidenceCandidate, ExodusDebugInspectorController } from "./exodusDebugTypes";

function TelemetryField({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-xs">
      <dt className="shrink-0 text-(color:--ex-text-muted)">{label}</dt>
      <dd className="min-w-0 truncate font-mono text-(color:--ex-text)">{value}</dd>
    </div>
  );
}

function formatBytesMiB(bytes: number | null): string {
  if (bytes === null) return "unknown";
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

function CommandDispatchForm({
  controller,
  onInspectEvidence,
}: {
  readonly controller: ExodusDebugInspectorController;
  readonly onInspectEvidence: (candidate: DebugEvidenceCandidate) => void;
}) {
  const { actions, telemetry, selectedProjectId } = controller;
  const [forkMode, setForkMode] = useState<ForkMode>("summary_continuation");
  const [forkTitle, setForkTitle] = useState("");
  const [forkCutRunId, setForkCutRunId] = useState("");
  const [restartMode, setRestartMode] = useState<SegmentRestartMode>("clean");

  const effectiveCutRunId = forkCutRunId || telemetry.latestCompletedRunId || "";
  const isBusy = actions.busyCommand !== null;

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-(color:--ex-text)">Command Dispatch</h3>
        <Badge size="sm" variant="outline">
          {selectedProjectId === null ? "projectless (null)" : `project: ${selectedProjectId}`}
        </Badge>
      </div>

      {actions.lastError !== null ? (
        <Alert variant="error">
          <AlertTitle>Command error</AlertTitle>
          <AlertDescription>{actions.lastError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col gap-1.5 rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/30 p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-(color:--ex-text)">Create Fork</span>
          <Button
            size="xs"
            variant="outline"
            disabled={!actions.canCreateFork || isBusy}
            onClick={() =>
              void actions.triggerFork({
                mode: forkMode,
                title: forkTitle,
                originCutRunId: effectiveCutRunId,
              })
            }
          >
            {actions.busyCommand?.startsWith("fork.") ? "Forking..." : "Create Fork"}
          </Button>
        </div>
        <ToggleGroup
          aria-label="Fork mode"
          value={[forkMode]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "summary_continuation" || next === "native_fork") setForkMode(next);
          }}
        >
          <Toggle value="summary_continuation">summary_continuation</Toggle>
          <Toggle value="native_fork">native_fork</Toggle>
        </ToggleGroup>
        <Input
          size="compact"
          font="mono"
          aria-label="Fork title"
          placeholder="Optional fork title"
          value={forkTitle}
          onChange={(event) => setForkTitle(event.target.value)}
        />
        {forkMode === "native_fork" ? (
          <Input
            size="compact"
            font="mono"
            aria-label="Origin cut run ID"
            placeholder="originCutRunId"
            value={effectiveCutRunId}
            onChange={(event) => setForkCutRunId(event.target.value)}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-2 rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/30 p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-(color:--ex-text)">Segment Transitions</span>
          <div className="flex flex-wrap gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={!actions.canSwitchSegment || isBusy}
              onClick={() => void actions.triggerSegmentSwitch(false)}
            >
              Switch Project
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!actions.canSwitchSegment || isBusy}
              onClick={() => void actions.triggerSegmentSwitch(true)}
            >
              Open New Segment
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!actions.canRestartSegment || isBusy}
              onClick={() => void actions.triggerSegmentRestart(restartMode)}
            >
              Restart Segment
            </Button>
          </div>
        </div>
        <ToggleGroup
          aria-label="Segment restart mode"
          value={[restartMode]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "clean" || next === "with_summary") setRestartMode(next);
          }}
        >
          <Toggle value="clean">clean</Toggle>
          <Toggle value="with_summary">with_summary</Toggle>
        </ToggleGroup>
      </div>

      {actions.lastReceipt !== null ? (
        <div className="flex flex-col gap-1.5 rounded-md border border-(--ex-border) bg-(--ex-canvas) p-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-medium text-(color:--ex-text)">
              {actions.lastReceipt.summary}
            </span>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                onInspectEvidence({
                  kind: "receipt",
                  id: actions.lastReceipt!.receiptId,
                  label: actions.lastReceipt!.command,
                })
              }
            >
              Inspect Receipt Evidence
            </Button>
          </div>
          <div className="font-mono text-(color:--ex-text-muted)">
            req: {actions.lastReceipt.requestId} | receipt: {actions.lastReceipt.receiptId}
          </div>
          <pre className="max-h-36 overflow-auto rounded bg-(--ex-surface-subtle)/40 p-2 font-mono text-xs text-(color:--ex-text)">
            {actions.lastReceipt.payloadJson}
          </pre>
        </div>
      ) : null}
    </section>
  );
}

function RuntimeIdentitySection({
  controller,
  onInspectEvidence,
}: {
  readonly controller: ExodusDebugInspectorController;
  readonly onInspectEvidence: (candidate: DebugEvidenceCandidate) => void;
}) {
  const { telemetry, physicalResource } = controller;
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
      <h3 className="text-xs font-semibold text-(color:--ex-text)">Read-Only Runtime Telemetry</h3>
      <dl className="flex flex-col gap-1">
        <TelemetryField
          label="Bot"
          value={
            telemetry.selectedBot
              ? `${telemetry.selectedBot.name} (${telemetry.selectedBot.botId})`
              : "none"
          }
        />
        <TelemetryField label="Main Conversation" value={telemetry.mainConversationId ?? "none"} />
        <TelemetryField label="Main Binding" value={telemetry.mainBinding?.bindingId ?? "none"} />
        <TelemetryField
          label="Segment Generation"
          value={
            telemetry.mainBinding === null ? "none" : `gen ${telemetry.mainBinding.generation}`
          }
        />
        <TelemetryField
          label="Pointer Version"
          value={telemetry.pointerVersion === null ? "none" : `v${telemetry.pointerVersion}`}
        />
        <TelemetryField label="Thread ID" value={telemetry.mainBinding?.threadId ?? "none"} />
        <TelemetryField
          label="Binding Project"
          value={telemetry.mainBinding?.projectId ?? "projectless (null)"}
        />
        <TelemetryField
          label="Active Run"
          value={
            telemetry.activeThreadRunId
              ? `${telemetry.activeThreadRunId} (${telemetry.activeThreadRunStatus ?? "unknown"})`
              : (telemetry.activeThreadRunStatus ?? "idle")
          }
        />
        <TelemetryField
          label="Switch Eligibility"
          value={
            telemetry.projectSwitchState === null
              ? "none"
              : telemetry.projectSwitchState.requiresGrantPrompt
                ? "grant_required"
                : telemetry.projectSwitchState.eligible
                  ? "eligible"
                  : "ineligible"
          }
        />
      </dl>

      <div className="flex flex-col gap-1 border-t border-(--ex-border)/70 pt-2">
        <span className="text-xs font-medium text-(color:--ex-text)">Physical Resources</span>
        <dl className="flex flex-col gap-1">
          <TelemetryField
            label="Resource Status"
            value={`${physicalResource.status} (${physicalResource.freshnessStatus})`}
          />
          <TelemetryField
            label="Containment"
            value={`${physicalResource.containment} / ${physicalResource.memoryDomain}`}
          />
          <TelemetryField
            label="Headroom"
            value={`${formatBytesMiB(physicalResource.limitingHeadroomBytes)} / ${formatBytesMiB(physicalResource.totalBytes)}`}
          />
          <TelemetryField
            label="CPU / Processes"
            value={`${physicalResource.cpuQuotaPercent === null ? "unbounded" : `${physicalResource.cpuQuotaPercent}% quota`} | ${physicalResource.trackedProcessCount} proc`}
          />
        </dl>
      </div>

      {telemetry.roomDetail !== null ? (
        <div className="flex flex-col gap-1 border-t border-(--ex-border)/70 pt-2">
          <span className="text-xs font-medium text-(color:--ex-text)">Selected Room</span>
          <dl className="flex flex-col gap-1">
            <TelemetryField
              label="Room"
              value={`${telemetry.roomDetail.room.name} (${telemetry.roomDetail.room.roomId})`}
            />
            <TelemetryField
              label="Room Project"
              value={telemetry.roomDetail.room.projectId ?? "projectless (null)"}
            />
            <TelemetryField
              label="Coordinator"
              value={telemetry.roomDetail.coordinator?.botId ?? "none"}
            />
            <TelemetryField
              label="Next Seq / Rev"
              value={`seq ${telemetry.roomDetail.room.nextSeq} / r${telemetry.roomDetail.room.revision}`}
            />
            <TelemetryField
              label="Active Members"
              value={
                telemetry.roomDetail.activeMembers.map((member) => member.botId).join(", ") ||
                "none"
              }
            />
          </dl>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5 border-t border-(--ex-border)/70 pt-2">
        <span className="text-xs font-medium text-(color:--ex-text)">
          Segments ({telemetry.segments.length})
        </span>
        {telemetry.segments.length === 0 ? (
          <p className="text-xs text-(color:--ex-text-muted)">No segment bindings recorded.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {telemetry.segments.map((segment) => (
              <div
                key={segment.bindingId}
                className="flex flex-wrap items-center justify-between gap-2 rounded bg-(--ex-surface-subtle)/40 px-2 py-1 font-mono text-xs"
              >
                <span className="truncate">
                  g{segment.generation} {segment.bindingId}
                </span>
                <span className="text-(color:--ex-text-muted)">
                  {segment.projectId ?? "projectless"} ({segment.status})
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-(--ex-border)/70 pt-2">
        <span className="text-xs font-medium text-(color:--ex-text)">
          Work Items in hot projection ({telemetry.workItems.length})
        </span>
        {telemetry.workItems.length === 0 ? (
          <p className="text-xs text-(color:--ex-text-muted)">
            No hot work records for this conversation.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {telemetry.workItems.map((entry) => (
              <div
                key={entry.workItem.workItemId}
                className="flex items-center justify-between gap-2 rounded bg-(--ex-surface-subtle)/40 px-2 py-1 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-(color:--ex-text)">
                    {entry.workItem.workItemId} [{entry.workItem.status}]
                  </div>
                  <div className="truncate text-(color:--ex-text-muted)">
                    attempt: {entry.currentAttempt?.attemptId ?? "none"} | run:{" "}
                    {entry.currentAttempt?.runId ?? "none"}
                  </div>
                </div>
                {entry.currentAttempt !== null ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() =>
                      onInspectEvidence({
                        kind: "attempt",
                        id: entry.currentAttempt!.attemptId,
                        label: entry.workItem.workItemId,
                      })
                    }
                  >
                    Evidence
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5 border-t border-(--ex-border)/70 pt-2">
        <span className="text-xs font-medium text-(color:--ex-text)">
          Forks ({telemetry.forks.length})
        </span>
        {telemetry.forks.length === 0 ? (
          <p className="text-xs text-(color:--ex-text-muted)">No forks from this conversation.</p>
        ) : (
          <div className="flex flex-col gap-1">
            {telemetry.forks.map((fork) => (
              <div
                key={fork.forkConversationId}
                className="flex flex-col gap-0.5 rounded bg-(--ex-surface-subtle)/40 px-2 py-1 font-mono text-xs"
              >
                <div className="truncate text-(color:--ex-text)">
                  {fork.title} ({fork.mode} / {fork.status})
                </div>
                <div className="truncate text-(color:--ex-text-muted)">
                  conv: {fork.forkConversationId} | bind: {fork.bindingId} | handoff:{" "}
                  {fork.handoffId ?? "none"}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function ExodusDebugRuntimeSection({
  controller,
  onInspectEvidence,
}: {
  readonly controller: ExodusDebugInspectorController;
  readonly onInspectEvidence: (candidate: DebugEvidenceCandidate) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <RuntimeIdentitySection controller={controller} onInspectEvidence={onInspectEvidence} />
      <CommandDispatchForm controller={controller} onInspectEvidence={onInspectEvidence} />
    </div>
  );
}
