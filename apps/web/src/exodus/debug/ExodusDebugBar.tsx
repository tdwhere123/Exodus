/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug bar intentionally uses untranslated English labels */
import type { ProjectId } from "@exodus/contracts";
import type { BotId, RoomId } from "@exodus/contracts/exodus";
import { BugIcon, ChevronDownIcon, ChevronUpIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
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

function statusBadgeVariant(status: DebugInspectorStatus): "success" | "warning" | "error" | "info" {
  switch (status) {
    case "ready":
      return "success";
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
        className="fixed end-3 bottom-3 z-40 flex max-w-4xl flex-col gap-2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-lg"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <BugIcon className="size-3.5 text-muted-foreground" />
            <span className="text-xs font-semibold text-foreground">Exodus Debug</span>
            <Badge size="sm" variant={statusBadgeVariant(controller.status)}>
              {controller.status}
            </Badge>
          </div>

          <Button
            size="xs"
            variant="ghost"
            aria-label={expanded ? "Collapse debug bar" : "Expand debug bar"}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? <ChevronDownIcon /> : <ChevronUpIcon />}
            {expanded ? "Hide" : "Show"}
          </Button>
          <Button size="xs" variant="outline" onClick={() => openTab(activeTab)}>
            Details
          </Button>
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
              <p className="text-xs text-muted-foreground">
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
                disabled={!actions.canStartWorker || isBusy}
                onClick={() =>
                  void actions.triggerWorker({
                    goal: "Inspect current context",
                    completionCondition: "Return concise summary",
                    prompt: "Inspect the current context and summarize status.",
                    grantProjectAccessOnConfirm: true,
                  })
                }
              >
                Worker
              </Button>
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
                <RefreshCwIcon />
                Obs
              </Button>
              <Button size="xs" variant="ghost" onClick={() => openTab("evidence")}>
                Evidence
              </Button>
              <Button size="xs" variant="ghost" onClick={() => openTab("persona")}>
                Persona
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted-foreground">
              <span>{summarizeObservationText(controller)}</span>
              <span>|</span>
              <span>
                res: {controller.physicalResource.status} (
                {controller.physicalResource.containment})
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
              <p className="font-mono text-xs text-destructive-foreground">{actions.lastError}</p>
            ) : actions.lastReceipt !== null ? (
              <p className="font-mono text-xs text-foreground">{actions.lastReceipt.summary}</p>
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
