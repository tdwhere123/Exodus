import { AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { ObservationRule } from "@exodus/contracts/observation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { FormRow } from "~/ui/form/FormRow";
import { EditorSelectRow } from "../../sources/automationEditorControls";
import { SENTINEL_NONE } from "../automationEditorSubmit";
import type { AutomationReportTargetOption } from "../automationProjection";
import { MatterChoices } from "../../../matter/selection/MatterChoices";
import { useMatterRead } from "../../../matter/matterQueries";

export function useRuleDestinations(
  host: EnvironmentId | null,
  enabled: boolean,
  rule: ObservationRule | null,
) {
  const [id, choose] = useState<string | null>(rule?.action.matterId ?? null);
  const [reportTargetId, setReportTargetId] = useState<string>(
    rule?.action.reportTargetConversationId ?? rule?.reportTargetConversationId ?? SENTINEL_NONE,
  );
  const read = useEnvironmentScope(host, AuthOrchestrationReadScope);
  const query = useMatterRead(host, enabled && read ? { action: "list", history: false } : null);
  const choices =
    enabled && read && !query.error && !query.isPending && query.data?.kind === "list"
      ? query.data.items.filter((card) => card.status === "active" || card.status === "ongoing")
      : [];
  const includes = (target: string) => choices.some((card) => card.matterId === target);
  // A subscription receipt can arrive after the selected matter has been paused.
  const canAssign = useStableCallback(includes);
  return {
    matterId: id,
    reportTargetId,
    setReportTargetId,
    reportTargetConversationId:
      reportTargetId === SENTINEL_NONE ? null : (reportTargetId as ConversationId),
    choose,
    choices,
    canAssign,
    unavailable: enabled && id !== null && !includes(id),
    pending: query.isPending,
    failed: !read || !!query.error,
  };
}

function RuleMatterField({
  matter,
  busy,
}: {
  matter: ReturnType<typeof useRuleDestinations>;
  busy: boolean;
}) {
  return (
    <div>
      <MatterChoices
        choices={matter.choices}
        target={matter.matterId}
        busy={busy}
        onChoose={matter.choose}
        onClear={() => matter.choose(null)}
        placeholder={matter.unavailable ? <bdi>{matter.matterId}</bdi> : <T>No primary matter</T>}
      />
      {matter.pending ? (
        <p role="status">
          <T>Checking matters…</T>
        </p>
      ) : matter.failed ? (
        <p role="status">
          <T>Matters unavailable. You can still save independent work.</T>
        </p>
      ) : matter.unavailable ? (
        <p role="alert">
          <T>Choose an active matter or clear the selection.</T>
        </p>
      ) : null}
    </div>
  );
}

export function RuleDestinationFields({
  destinations,
  reportTargets,
  busy,
}: {
  destinations: ReturnType<typeof useRuleDestinations>;
  reportTargets: readonly AutomationReportTargetOption[];
  busy: boolean;
}) {
  const t = useMessages();
  return (
    <>
      <FormRow
        label={<T>Primary matter</T>}
        description={
          <T>
            Only new work is linked. Sharing source data and approving actions and costs require
            separate permissions.
          </T>
        }
        control={<RuleMatterField matter={destinations} busy={busy} />}
      />
      <EditorSelectRow
        label={<T>Report target</T>}
        description={<T>Send reports only to the selected conversation.</T>}
        ariaLabel={t(msg("Report delivery target"))}
        value={destinations.reportTargetId}
        onValueChange={destinations.setReportTargetId}
        items={[
          { value: SENTINEL_NONE, label: t(msg("No report delivery target")) },
          ...reportTargets.map((target) => ({
            value: target.conversationId,
            label: target.label,
          })),
        ]}
        disabled={busy}
      />
    </>
  );
}
