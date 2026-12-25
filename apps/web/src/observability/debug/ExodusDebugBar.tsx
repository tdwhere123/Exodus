/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug bar intentionally uses untranslated English labels */
import type { ProjectId, BotId, RoomId } from "@exodus/contracts/protocol/identity";
import { ArrowClockwise, Bug, CaretDown, CaretUp } from "~/ui/icons";
import { useState } from "react";

import "./exodusDebugBar.css";

import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { toEvidenceQueryRequest } from "./exodusDebugClient";
import { ExodusDebugDetailsDrawer } from "./ExodusDebugDetailsDrawer";
import type {
  DebugDetailsTab,
  DebugEvidenceCandidate,
  DebugInspectorStatus,
  ExodusDebugInspectorController,
} from "./exodusDebugTypes";

const PROJECTLESS_VALUE = "__projectless__";
const NONE_VALUE = "__none__";

export interface ExodusDebugBarProps {
  readonly controller: ExodusDebugInspectorController;
  readonly defaultExpanded?: boolean;
  readonly defaultDrawerOpen?: boolean;
  readonly defaultTab?: DebugDetailsTab;
}

function statusBadgeVariant(
  status: DebugInspectorStatus,
): "secondary" | "warning" | "error" | "info" {
  switch (status) {
    case "ready":
      return "secondary";
    case "loading":
      return "info";
    case "empty":
      return "warning";
    case "error":
      return "error";
  }
}

function summarizeObservationText(controller: ExodusDebugInspectorController): string {
  const { health } = controller.observation;
  return `obs ${health.subscriptions.length} (c:${health.coverageCounts.complete} p:${health.coverageCounts.partial} gap:${health.coverageCounts.historyGap} paused:${health.suppressed.withheldRulePaused} off:${health.suppressed.suppressedOffline} q:${health.suppressed.suppressedQuota})`;
}

export function ExodusDebugBar({
  controller,
  defaultExpanded = true,
  defaultDrawerOpen = false,
  defaultTab = "telemetry",
}: ExodusDebugBarProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [drawerOpen, setDrawerOpen] = useState(defaultDrawerOpen);
  const [activeTab, setActiveTab] = useState<DebugDetailsTab>(defaultTab);
  const [evidenceSeed, setEvidenceSeed] = useState<DebugEvidenceCandidate | null>(null);

  const selectedBot = controller.bots.find((bot) => bot.botId === controller.selectedBotId) ?? null;
  const selectedRoom =
    controller.rooms.find((room) => room.roomId === controller.selectedRoomId) ?? null;
  const selectedProject =
    controller.projects.find((project) => project.id === controller.selectedProjectId) ?? null;

  const openTab = (tab: DebugDetailsTab) => {
    setActiveTab(tab);
    setDrawerOpen(true);
    if (
      tab === "persona" &&
      controller.selectedBotId !== null &&
      controller.persona.loadedBotId !== controller.selectedBotId &&
      controller.persona.status !== "loading"
    ) {
      void controller.persona.refreshCurrent(controller.selectedBotId);
    }
  };

  const inspectEvidenceCandidate = (candidate: DebugEvidenceCandidate) => {
    setEvidenceSeed(candidate);
    setActiveTab("evidence");
    setDrawerOpen(true);
    void controller.evidence.query(toEvidenceQueryRequest(candidate));
  };

  const { actions, telemetry } = controller;
  const isBusy = actions.busyCommand !== null;

  return (
    <>
      <aside
        aria-label="Exodus dev debug bar"
        data-testid="exodus-debug-bar"
        data-expanded={expanded ? "true" : "false"}
        className={
          expanded
            ? "fixed start-2.5 bottom-11 z-40 flex max-w-[min(56rem,calc(100vw-1.5rem))] flex-col gap-2 rounded-xl border border-(--ex-border) bg-(--ex-surface) p-2.5 text-(color:--ex-text) shadow-lg"
            : "fixed start-2.5 bottom-11 z-40 flex max-w-[min(224px,calc(100vw-1.5rem))] flex-col rounded-xl border border-(--ex-border) bg-(--ex-surface)/95 px-2 py-1 text-(color:--ex-text) shadow-md backdrop-blur-sm"
        }
      >
        <div
          className={expanded ? "flex flex-wrap items-center gap-1.5" : "flex items-center gap-1.5"}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <Bug className="size-3.5 shrink-0 text-(color:--ex-text-muted)" />
            <span className="truncate text-xs font-semibold text-(color:--ex-text)">
              {expanded ? "Exodus Debug" : "Debug"}
            </span>
            <Badge
              size="sm"
              variant={statusBadgeVariant(controller.status)}
              {...(controller.status === "ready"
                ? { className: "bg-(--ex-selected-fill) text-(color:--ex-text-muted)" }
                : {})}
            >
              {controller.status}
            </Badge>
          </div>

          <Button
            size="xs"
            variant="ghost"
            aria-label={expanded ? "Collapse debug bar" : "Expand debug bar"}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <CaretDown /> : <CaretUp />}
            {expanded ? "Hide" : null}
          </Button>
          {expanded ? (
            <Button size="xs" variant="outline" onClick={() => openTab(activeTab)}>
              Details
            </Button>
          ) : null}
        </div>

        {expanded ? (
          <div className="flex flex-col gap-2">
            {controller.status === "error" && controller.errorMessage !== null ? (
              <Alert variant="error">
                <AlertTitle>Projection error</AlertTitle>
                <AlertDescription>{controller.errorMessage}</AlertDescription>
              </Alert>
            ) : null}

            {controller.status === "empty" ? (
              <p className="text-xs text-(color:--ex-text-muted)">
                {controller.environmentId === null
                  ? "No primary environment connected."
                  : "No Bots or Rooms registered yet; projectless context and observation sync remain inspectable."}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Select<BotId | typeof NONE_VALUE>
                value={controller.selectedBotId ?? NONE_VALUE}
                disabled={controller.bots.length === 0}
                onValueChange={(value) => {
                  if (value !== null) {
                    controller.onSelectBotId(value === NONE_VALUE ? null : value);
                  }
                }}
              >
                <SelectTrigger size="xs" className="w-36" aria-label="Select Bot">
                  <SelectValue>
                    {selectedBot ? `Bot: ${selectedBot.name}` : "Bot: none"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {controller.bots.length === 0 ? (
                    <SelectItem value={NONE_VALUE}>No bots</SelectItem>
                  ) : (
                    controller.bots.map((bot) => (
                      <SelectItem key={bot.botId} value={bot.botId}>
                        {bot.name} ({bot.lifecycle})
                      </SelectItem>
                    ))
                  )}
                </SelectPopup>
              </Select>

              <Select<RoomId | typeof NONE_VALUE>
                value={controller.selectedRoomId ?? NONE_VALUE}
                disabled={controller.rooms.length === 0}
                onValueChange={(value) => {
                  if (value !== null) {
                    controller.onSelectRoomId(value === NONE_VALUE ? null : value);
                  }
                }}
              >
                <SelectTrigger size="xs" className="w-36" aria-label="Select Room">
                  <SelectValue>
                    {selectedRoom ? `Room: ${selectedRoom.name}` : "Room: none"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  {controller.rooms.length === 0 ? (
                    <SelectItem value={NONE_VALUE}>No rooms</SelectItem>
                  ) : (
                    controller.rooms.map((room) => (
                      <SelectItem key={room.roomId} value={room.roomId}>
                        {room.name}
                      </SelectItem>
                    ))
                  )}
                </SelectPopup>
              </Select>

              <Select<ProjectId | typeof PROJECTLESS_VALUE>
                value={controller.selectedProjectId ?? PROJECTLESS_VALUE}
                onValueChange={(value) => {
                  if (value !== null) {
                    controller.onSelectProjectId(value === PROJECTLESS_VALUE ? null : value);
                  }
                }}
              >
                <SelectTrigger size="xs" className="w-44" aria-label="Select Project">
                  <SelectValue>
                    {selectedProject ? `Project: ${selectedProject.title}` : "Projectless (null)"}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup alignItemWithTrigger={false}>
                  <SelectItem value={PROJECTLESS_VALUE}>Projectless (null)</SelectItem>
                  {controller.projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={!actions.canCreateFork || isBusy}
                onClick={() =>
                  void actions.triggerFork({
                    mode: "summary_continuation",
                    title: "",
                    originCutRunId: telemetry.latestCompletedRunId ?? "",
                  })
                }
              >
                Fork
              </Button>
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
                disabled={!actions.canRestartSegment || isBusy}
                onClick={() => void actions.triggerSegmentRestart("clean")}
              >
                Restart
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={controller.environmentId === null || controller.observation.refreshing}
                aria-label="Refresh observation sync"
                onClick={() => void controller.observation.refresh()}
              >
                <ArrowClockwise />
                Obs
              </Button>
              <Button size="xs" variant="ghost" onClick={() => openTab("evidence")}>
                Evidence
              </Button>
              <Button size="xs" variant="ghost" onClick={() => openTab("persona")}>
                Persona
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-(color:--ex-text-muted)">
              <span>{summarizeObservationText(controller)}</span>
              <span>|</span>
              <span>
                res: {controller.physicalResource.status} ({controller.physicalResource.containment}
                )
              </span>
              <span>|</span>
              <span>
                bind: {telemetry.mainBinding?.bindingId ?? "none"} (
                {telemetry.pointerVersion === null ? "v-" : `v${telemetry.pointerVersion}`})
              </span>
              <span>|</span>
              <span>run: {telemetry.activeThreadRunId ?? "idle"}</span>
            </div>

            {actions.lastError !== null ? (
              <p className="font-mono text-xs text-(color:--ex-error)">{actions.lastError}</p>
            ) : actions.lastReceipt !== null ? (
              <p className="font-mono text-xs text-(color:--ex-text)">
                {actions.lastReceipt.summary}
              </p>
            ) : null}
          </div>
        ) : null}
      </aside>

      <ExodusDebugDetailsDrawer
        open={drawerOpen}
        activeTab={activeTab}
        onOpenChange={setDrawerOpen}
        onTabChange={setActiveTab}
        controller={controller}
        evidenceSeed={evidenceSeed}
        onInspectEvidence={inspectEvidenceCandidate}
      />
    </>
  );
}
