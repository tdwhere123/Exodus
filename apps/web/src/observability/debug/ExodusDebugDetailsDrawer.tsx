/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug drawer intentionally stays untranslated English */
import type { EvidenceQueryRequest } from "@exodus/contracts/source";

import { ScrollArea } from "~/ui/layout/scroll-area";
import { Separator } from "~/ui/layout/separator";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "~/ui/overlays/sheet";
import { Toggle, ToggleGroup } from "~/ui/primitives/toggle-group";
import {
  ExodusDebugEvidenceTab,
  ExodusDebugObservationTab,
  ExodusDebugPersonaTab,
} from "./ExodusDebugInspectionTabs";
import { ExodusDebugRuntimeSection } from "./ExodusDebugRuntimeSection";
import type {
  DebugDetailsTab,
  DebugEvidenceCandidate,
  ExodusDebugInspectorController,
} from "./exodusDebugTypes";

interface ExodusDebugDetailsDrawerProps {
  readonly open: boolean;
  readonly activeTab: DebugDetailsTab;
  readonly onOpenChange: (open: boolean) => void;
  readonly onTabChange: (tab: DebugDetailsTab) => void;
  readonly controller: ExodusDebugInspectorController;
  readonly evidenceSeed?: {
    readonly kind: EvidenceQueryRequest["kind"];
    readonly id: string;
  } | null;
  readonly onInspectEvidence: (candidate: DebugEvidenceCandidate) => void;
}

export function ExodusDebugDetailsDrawer({
  open,
  activeTab,
  onOpenChange,
  onTabChange,
  controller,
  evidenceSeed,
  onInspectEvidence,
}: ExodusDebugDetailsDrawerProps) {
  const handleTabSelect = (nextTab: DebugDetailsTab) => {
    onTabChange(nextTab);
    if (
      nextTab === "persona" &&
      controller.selectedBotId !== null &&
      controller.persona.loadedBotId !== controller.selectedBotId &&
      controller.persona.status !== "loading"
    ) {
      void controller.persona.refreshCurrent(controller.selectedBotId);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>Exodus Dev Inspector</SheetTitle>
          <SheetDescription>
            Environment: {controller.environmentId ?? "none"} | Cursor:{" "}
            {controller.projectionCursorLabel ?? "uninitialized"}
          </SheetDescription>
          <ToggleGroup
            aria-label="Debug inspector sections"
            value={[activeTab]}
            onValueChange={(values) => {
              const next = values[0];
              if (
                next === "telemetry" ||
                next === "observation" ||
                next === "evidence" ||
                next === "persona"
              ) {
                handleTabSelect(next);
              }
            }}
          >
            <Toggle value="telemetry">Runtime</Toggle>
            <Toggle value="observation">Observation</Toggle>
            <Toggle value="evidence">Evidence</Toggle>
            <Toggle value="persona">Persona</Toggle>
          </ToggleGroup>
        </SheetHeader>
        <Separator />
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-4">
            {activeTab === "telemetry" ? (
              <ExodusDebugRuntimeSection
                controller={controller}
                onInspectEvidence={onInspectEvidence}
              />
            ) : activeTab === "observation" ? (
              <ExodusDebugObservationTab controller={controller} />
            ) : activeTab === "evidence" ? (
              <ExodusDebugEvidenceTab
                key={evidenceSeed ? `${evidenceSeed.kind}:${evidenceSeed.id}` : "default"}
                controller={controller}
                {...(evidenceSeed
                  ? { initialKind: evidenceSeed.kind, initialId: evidenceSeed.id }
                  : {})}
              />
            ) : (
              <ExodusDebugPersonaTab controller={controller} />
            )}
          </div>
        </ScrollArea>
      </SheetPopup>
    </Sheet>
  );
}
