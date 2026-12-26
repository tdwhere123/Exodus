import {
  ObservationRuleId,
  type BotId,
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import type { ResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { msg, useMessages } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { ConnectedAutomationEditorModal } from "~/domains/work/automation/connected/ConnectedAutomationEditorModal";
import {
  buildToggleAutomationRulePlan,
  classifyAutomationCommandResult,
  makeAutomationRequestId,
  selectAutomationsByResponsibleBot,
} from "~/domains/work/automation/connected/automationProjection";
import { defaultSpaceStore } from "~/space/spaceStore";
import {
  useExodusDispatchCommand,
  useExodusDomainProjection,
  useExodusObservationProjection,
} from "~/environments/exodus";
import { Spinner } from "~/ui/layout/spinner";
import { toastManager } from "~/ui/layout/toast";
import { openWorkspaceResource } from "./workspaceViewPool";

const BotAutomationsSection = lazy(() =>
  import("~/domains/work/automation/BotAutomationsSection").then((module) => ({
    default: module.BotAutomationsSection,
  })),
);

export function WorkspaceBotAutomations({
  botId,
  environmentId,
  onNavigate,
}: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly onNavigate: () => void;
}) {
  const resolve = useMessages();
  const domain = useExodusDomainProjection(environmentId, [
    "bots",
    "conversations",
    "grants",
    "rooms",
    "automationReports",
  ]);
  const observation = useExodusObservationProjection(environmentId, undefined, [
    "subscriptions",
    "cursors",
    "coverageIntervals",
    "rules",
    "deliveries",
    "automationGrants",
    "disclosureGrants",
  ]);
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [editorOpen, setEditorOpen] = useState(false);
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set());
  const group = selectAutomationsByResponsibleBot(domain.state, observation.state, botId, {
    resolve,
  });

  const canMutate = domain.status === "ready" && observation.status === "ready";
  const sectionStatus =
    observation.status === "error"
      ? "error"
      : observation.status === "idle" || observation.status === "loading"
        ? "loading"
        : "ready";

  const toggleRule = (ruleId: string, enabled: boolean) => {
    if (!canMutate) return;
    const rule = group.rules.find((entry) => entry.ruleId === ruleId)?.rule;
    if (!rule || environmentId === null || pending.has(ruleId)) return;
    const plan = buildToggleAutomationRulePlan(rule, enabled, makeAutomationRequestId());
    if (plan.kind !== "ready") return;
    setPending((current) => new Set(current).add(ruleId));
    void dispatchCommand(environmentId, plan.envelope)
      .then((receipt) => {
        const result = classifyAutomationCommandResult(receipt);
        if (result.kind !== "accepted") {
          toastManager.add({ type: "error", title: result.message });
        }
      })
      .catch(() => {
        toastManager.add({ type: "error", title: resolve(msg("Could not update automation.")) });
      })
      .finally(() => {
        setPending((current) => {
          const next = new Set(current);
          next.delete(ruleId);
          return next;
        });
      });
  };
  const navigate = (resource: ResourceRef) => {
    if (openWorkspaceResource(defaultSpaceStore, resource)) onNavigate();
  };

  return (
    <Suspense fallback={<Spinner size="sm" tone="muted" />}>
      <BotAutomationsSection
        botId={botId}
        botName={group.botName}
        rules={group.rules.map(({ summary }) => summary)}
        defaultExpanded
        status={sectionStatus}
        pendingToggleIds={pending}
        onCreateAutomation={canMutate && group.botActive ? () => setEditorOpen(true) : undefined}
        {...(canMutate && { onToggleEnabled: toggleRule })}
        onInspectRule={(id) =>
          navigate({
            kind: "automation",
            ruleId: ObservationRuleId.make(id),
          })
        }
        onReviewApproval={() => navigate({ kind: "attention" })}
        {...(observation.status === "error"
          ? { errorMessage: resolve(msg("Unable to load automations.")) }
          : {})}
      />
      {editorOpen ? (
        <ConnectedAutomationEditorModal
          open={editorOpen}
          onOpenChange={setEditorOpen}
          defaultKind="rule"
          defaultResponsibleBotId={botId}
        />
      ) : null}
    </Suspense>
  );
}
