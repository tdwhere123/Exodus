/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug inspector intentionally renders developer English */
import {
  ReceiptId,
  RequestId,
  WorkAttemptId,
  type BotId,
} from "@exodus/contracts/protocol/identity";
import type { EvidenceQueryRequest } from "@exodus/contracts/source";
import type {
  PersonaDocumentKind,
  PersonaDocumentSelector,
  PersonaDocumentView,
} from "@exodus/contracts/bot";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Toggle, ToggleGroup } from "~/ui/primitives/toggle-group";
import { toEvidenceQueryRequest } from "./exodusDebugClient";
import type { ExodusDebugInspectorController, ObservationCoverageLabel } from "./exodusDebugTypes";

function coverageBadgeVariant(
  label: ObservationCoverageLabel,
): "success" | "warning" | "error" | "outline" {
  switch (label) {
    case "complete":
      return "success";
    case "partial":
      return "warning";
    case "history_gap":
      return "error";
    case "uninitialized":
      return "outline";
  }
}

export function ExodusDebugObservationTab({
  controller,
}: {
  readonly controller: ExodusDebugInspectorController;
}) {
  const { observation } = controller;
  const { health } = observation;

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-(color:--ex-text)">Observation Sync Health</h3>
          <p className="text-xs text-(color:--ex-text-muted)">
            Last refresh: {health.lastRefreshedAt ?? "not synced yet"}
          </p>
        </div>
        <Button
          size="xs"
          variant="outline"
          disabled={controller.environmentId === null || observation.refreshing}
          onClick={() => void observation.refresh()}
        >
          {observation.refreshing ? "Refreshing..." : "Refresh Snapshot"}
        </Button>
      </div>

      {observation.errorMessage !== null ? (
        <Alert variant="error">
          <AlertTitle>Observation sync error</AlertTitle>
          <AlertDescription>{observation.errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        <Badge size="sm" variant="outline">
          subs: {health.subscriptions.length}
        </Badge>
        <Badge size="sm" variant="success">
          complete: {health.coverageCounts.complete}
        </Badge>
        <Badge size="sm" variant="warning">
          partial: {health.coverageCounts.partial}
        </Badge>
        <Badge size="sm" variant="error">
          history_gap: {health.coverageCounts.historyGap}
        </Badge>
        <Badge size="sm" variant="outline">
          withheld paused: {health.suppressed.withheldRulePaused}
        </Badge>
        <Badge size="sm" variant="outline">
          awaiting approval: {health.awaitingApprovalRuleCount}
        </Badge>
        <Badge size="sm" variant="outline">
          grants: {health.activeAutomationGrantCount} auto / {health.activeDisclosureGrantCount}{" "}
          disc
        </Badge>
        <Badge size="sm" variant="outline">
          suppressed offline: {health.suppressed.suppressedOffline}
        </Badge>
        <Badge size="sm" variant="outline">
          suppressed quota: {health.suppressed.suppressedQuota}
        </Badge>
        <Badge size="sm" variant="outline">
          suppressed auth: {health.suppressed.suppressedUnauthorized}
        </Badge>
      </div>

      {observation.status === "loading" ? (
        <p className="text-xs text-(color:--ex-text-muted)">Subscribing to observation stream...</p>
      ) : health.subscriptions.length === 0 ? (
        <p className="text-xs text-(color:--ex-text-muted)">No observation subscriptions found.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {health.subscriptions.map((row) => (
            <div
              key={row.subscription.subscriptionId}
              className="flex flex-col gap-1 rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/30 p-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono font-medium text-(color:--ex-text)">
                  {row.subscription.subscriptionId} ({row.subscription.sourceKind})
                </span>
                <Badge size="sm" variant={coverageBadgeVariant(row.coverageLabel)}>
                  {row.coverageLabel}
                </Badge>
              </div>
              <div className="font-mono text-(color:--ex-text-muted)">
                target: {row.subscription.targetKey} | status: {row.subscription.status} | project:{" "}
                {row.subscription.projectId ?? "projectless (null)"}
              </div>
              <div className="font-mono text-(color:--ex-text-muted)">
                cursor sync: {row.cursorHealth.lastSyncAt ?? "never"}
                {row.cursorHealth.coverageIntervals.length > 0
                  ? ` | intervals: ${row.cursorHealth.coverageIntervals.length}`
                  : ""}
                {row.cursorHealth.gapReason ? ` | gap: ${row.cursorHealth.gapReason}` : ""}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function buildEvidenceRequest(
  kind: EvidenceQueryRequest["kind"],
  rawId: string,
): EvidenceQueryRequest | null {
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  switch (kind) {
    case "request":
      return { kind: "request", requestId: RequestId.make(trimmed) };
    case "receipt":
      return { kind: "receipt", receiptId: ReceiptId.make(trimmed) };
    case "attempt":
      return { kind: "attempt", attemptId: WorkAttemptId.make(trimmed) };
  }
}

export function ExodusDebugEvidenceTab({
  controller,
  initialKind,
  initialId,
}: {
  readonly controller: ExodusDebugInspectorController;
  readonly initialKind?: EvidenceQueryRequest["kind"];
  readonly initialId?: string;
}) {
  const { evidence, telemetry } = controller;
  const [kind, setKind] = useState<EvidenceQueryRequest["kind"]>(initialKind ?? "receipt");
  const [idInput, setIdInput] = useState(initialId ?? "");

  const parsedRequest = buildEvidenceRequest(kind, idInput);

  return (
    <div className="flex flex-col gap-3">
      <section className="flex flex-col gap-2.5 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-(color:--ex-text)">Evidence Query</h3>
          <Button
            size="xs"
            variant="outline"
            disabled={
              controller.environmentId === null ||
              parsedRequest === null ||
              evidence.status === "loading"
            }
            onClick={() => {
              if (parsedRequest !== null) void evidence.query(parsedRequest);
            }}
          >
            {evidence.status === "loading" ? "Querying..." : "Query Evidence"}
          </Button>
        </div>

        <ToggleGroup
          aria-label="Evidence lookup kind"
          value={[kind]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "request" || next === "receipt" || next === "attempt") setKind(next);
          }}
        >
          <Toggle value="receipt">receipt</Toggle>
          <Toggle value="request">request</Toggle>
          <Toggle value="attempt">attempt</Toggle>
        </ToggleGroup>

        <Input
          size="compact"
          font="mono"
          aria-label="Evidence target ID"
          placeholder="Enter requestId, receiptId, or attemptId"
          value={idInput}
          onChange={(event) => setIdInput(event.target.value)}
        />

        {telemetry.evidenceCandidates.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {telemetry.evidenceCandidates.map((candidate) => (
              <Button
                key={`${candidate.kind}:${candidate.id}`}
                size="xs"
                variant="ghost"
                onClick={() => {
                  setKind(candidate.kind);
                  setIdInput(candidate.id);
                  void evidence.query(toEvidenceQueryRequest(candidate));
                }}
              >
                {candidate.label}
              </Button>
            ))}
          </div>
        ) : null}

        {evidence.errorMessage !== null ? (
          <Alert variant="error">
            <AlertTitle>Evidence query failed</AlertTitle>
            <AlertDescription>{evidence.errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        {evidence.result !== null ? (
          evidence.result.kind === "not_found" ? (
            <p className="text-xs text-(color:--ex-text-muted)">
              No evidence record found for that ID.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/30 p-2 font-mono text-xs">
              <div>
                outcome: {evidence.result.receiptOutcome ?? "none"} | receipt:{" "}
                {evidence.result.receiptId ?? "none"}
              </div>
              <div>
                request: {evidence.result.requestId ?? "none"} | attempt:{" "}
                {evidence.result.attemptId ?? "none"}
              </div>
              <div>effects ({evidence.result.effects.length}):</div>
              {evidence.result.effects.map((effect) => (
                <div key={effect.effectId} className="text-(color:--ex-text-muted)">
                  - {effect.effectId}: {effect.status}
                </div>
              ))}
              <div>native commands ({evidence.result.native.length}):</div>
              {evidence.result.native.map((native) => (
                <div
                  key={`${native.commandId}:${native.threadId}`}
                  className="text-(color:--ex-text-muted)"
                >
                  - cmd {native.commandId} | thread {native.threadId} | run {native.runId ?? "none"}
                </div>
              ))}
            </div>
          )
        ) : null}
      </section>

      <section className="flex flex-col gap-2 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
        <h3 className="text-xs font-semibold text-(color:--ex-text)">
          Handoffs ({telemetry.handoffCandidates.length})
        </h3>
        {telemetry.handoffCandidates.length === 0 ? (
          <p className="text-xs text-(color:--ex-text-muted)">
            No handoffs observed for the selected Bot yet.
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            {telemetry.handoffCandidates.map((handoff) => (
              <div
                key={handoff.handoffId}
                className="flex items-center justify-between gap-2 rounded bg-(--ex-surface-subtle)/40 px-2 py-1 font-mono text-xs"
              >
                <span className="truncate text-(color:--ex-text)">{handoff.handoffId}</span>
                <span className="text-(color:--ex-text-muted)">
                  {handoff.source}: {handoff.detail}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function selectorForKind(kind: PersonaDocumentKind, botId: BotId): PersonaDocumentSelector {
  switch (kind) {
    case "public_baseline":
      return { kind: "public_baseline" };
    case "about_me":
      return { kind: "about_me" };
    case "self_agreement":
      return { kind: "self_agreement", botId };
    case "self_habits":
      return { kind: "self_habits", botId };
  }
}

function selectDocByKind(
  documents: NonNullable<ExodusDebugInspectorController["persona"]["documents"]>,
  kind: PersonaDocumentKind,
): PersonaDocumentView {
  switch (kind) {
    case "public_baseline":
      return documents.publicBaseline;
    case "about_me":
      return documents.aboutMe;
    case "self_agreement":
      return documents.selfAgreement;
    case "self_habits":
      return documents.selfHabits;
  }
}

export function ExodusDebugPersonaTab({
  controller,
}: {
  readonly controller: ExodusDebugInspectorController;
}) {
  const { persona, selectedBotId } = controller;
  const [selectedKind, setSelectedKind] = useState<PersonaDocumentKind>("public_baseline");

  const activeDoc =
    persona.documents !== null ? selectDocByKind(persona.documents, selectedKind) : null;
  const historyEntries = persona.historyByKind[selectedKind];

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-(--ex-border) bg-(--ex-surface) p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-(color:--ex-text)">
          Persona Documents (Read-Only)
        </h3>
        <div className="flex gap-1.5">
          <Button
            size="xs"
            variant="outline"
            disabled={selectedBotId === null || persona.status === "loading"}
            onClick={() => {
              if (selectedBotId !== null) void persona.refreshCurrent(selectedBotId);
            }}
          >
            {persona.status === "loading" ? "Loading..." : "Load Current"}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={selectedBotId === null || persona.historyLoadingKind === selectedKind}
            onClick={() => {
              if (selectedBotId !== null) {
                void persona.loadHistory(selectorForKind(selectedKind, selectedBotId));
              }
            }}
          >
            {persona.historyLoadingKind === selectedKind ? "Loading..." : "Load History"}
          </Button>
        </div>
      </div>

      <ToggleGroup
        aria-label="Persona document kind"
        value={[selectedKind]}
        onValueChange={(values) => {
          const next = values[0];
          if (
            next === "public_baseline" ||
            next === "about_me" ||
            next === "self_agreement" ||
            next === "self_habits"
          ) {
            setSelectedKind(next);
          }
        }}
      >
        <Toggle value="public_baseline">public_baseline</Toggle>
        <Toggle value="about_me">about_me</Toggle>
        <Toggle value="self_agreement">self_agreement</Toggle>
        <Toggle value="self_habits">self_habits</Toggle>
      </ToggleGroup>

      {persona.errorMessage !== null ? (
        <Alert variant="error">
          <AlertTitle>Persona query failed</AlertTitle>
          <AlertDescription>{persona.errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      {selectedBotId === null ? (
        <p className="text-xs text-(color:--ex-text-muted)">
          Select a Bot to inspect persona documents.
        </p>
      ) : activeDoc === null ? (
        <p className="text-xs text-(color:--ex-text-muted)">
          Click Load Current to fetch the 4 persona documents for {selectedBotId}.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
            <Badge size="sm" variant="info">
              rev: {activeDoc.revision ?? "unwritten"}
            </Badge>
            <Badge size="sm" variant="outline">
              integrity: {activeDoc.integrity}
            </Badge>
            <span className="text-(color:--ex-text-muted)">
              {activeDoc.byteLength}B | source: {activeDoc.triggerSource ?? "none"}
            </span>
          </div>
          <pre className="max-h-52 overflow-auto rounded-md border border-(--ex-border)/70 bg-(--ex-surface-subtle)/40 p-2 font-mono text-xs whitespace-pre-wrap text-(color:--ex-text)">
            {activeDoc.content || "(empty document)"}
          </pre>
        </div>
      )}

      {historyEntries !== undefined ? (
        <div className="flex flex-col gap-1.5 border-t border-(--ex-border)/70 pt-2">
          <span className="text-xs font-medium text-(color:--ex-text)">
            History ({historyEntries.length})
          </span>
          {historyEntries.length === 0 ? (
            <p className="text-xs text-(color:--ex-text-muted)">
              No history entries for this document.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {historyEntries.map((entry) => (
                <div
                  key={entry.revision}
                  className="flex flex-col gap-1 rounded border border-(--ex-border)/70 bg-(--ex-surface-subtle)/30 p-2 text-xs"
                >
                  <div className="font-mono text-(color:--ex-text)">
                    rev {entry.revision} | {entry.triggerSource} | {entry.createdAt}
                  </div>
                  <pre className="max-h-28 overflow-auto font-mono text-xs whitespace-pre-wrap text-(color:--ex-text-muted)">
                    {entry.content || "(empty)"}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
