import type { AutomationExecutorKind, AutomationRuleAction } from "@exodus/contracts/automation";
import { T, msg, useMessages } from "gt-react";

import { FormRow } from "~/ui/form/FormRow";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { EditorSelectRow } from "../../sources/automationEditorControls";

export type EventHandlingChoice = NonNullable<AutomationRuleAction["eventHandling"]> | null;

export function RuleExecutionFields({
  executorKind,
  canChooseExecutor,
  onExecutorChange,
  eventHandling,
  onHandlingChange,
  disabled,
}: {
  readonly executorKind: AutomationExecutorKind;
  readonly canChooseExecutor: boolean;
  readonly onExecutorChange: (next: AutomationExecutorKind) => void;
  readonly eventHandling: EventHandlingChoice;
  readonly onHandlingChange: (next: EventHandlingChoice) => void;
  readonly disabled: boolean;
}) {
  const t = useMessages();
  return (
    <>
      {canChooseExecutor && (
        <FormRow
          label={<T>Execution</T>}
          control={
            <SegmentedControl
              ariaLabel={t(msg("Execution mode"))}
              value={executorKind}
              onValueChange={onExecutorChange}
              items={[
                { id: "bot_worker", label: t(msg("Model-backed Bot")) },
                { id: "deterministic_workflow", label: t(msg("Deterministic")) },
              ]}
              size="sm"
            />
          }
        />
      )}
      {executorKind === "bot_worker" && (
        <EditorSelectRow
          label={<T>Event handling</T>}
          ariaLabel={t(msg("Event handling"))}
          description={
            eventHandling === "each" ? (
              <T>The Worker must check every event it claims.</T>
            ) : eventHandling === "latest" ? (
              <T>
                The Worker confirms the target revision without automatically taking external
                actions.
              </T>
            ) : (
              <T>The Worker can look up events as needed.</T>
            )
          }
          value={eventHandling ?? "lookup"}
          onValueChange={(next) =>
            onHandlingChange(next === "each" || next === "latest" ? next : null)
          }
          items={[
            { value: "lookup", label: t(msg("Look up as needed")) },
            { value: "each", label: t(msg("Check each event")) },
            { value: "latest", label: t(msg("Check latest state")) },
          ]}
          disabled={disabled}
        />
      )}
    </>
  );
}
