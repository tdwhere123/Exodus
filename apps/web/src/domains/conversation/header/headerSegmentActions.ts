import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { SegmentSwitchSuccess } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useState } from "react";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { toastManager } from "~/ui/layout/toast";

import {
  buildSwitchProjectPlan,
  dispatchSegmentEnvelope,
  formatSegmentUnavailableReason,
  toHeaderGrantBlocker,
} from "./headerController";
import type {
  ConversationHeaderProjection,
  HeaderProjectOption,
  ProjectGrantRequiredOutcome,
  SegmentDispatchInput,
  SegmentPlanResult,
} from "./headerTypes";

export interface SegmentActionsInput {
  readonly domainState?: DomainProjectionState | undefined;
  readonly botId?: BotId | null | undefined;
  readonly onDispatchEnvelope?:
    | ((envelope: CommandEnvelope) => Promise<SegmentDispatchInput>)
    | undefined;
  readonly onGrantRequired?: ((blocker: ProjectGrantRequiredOutcome) => void) | undefined;
  readonly onSegmentSwitched?: ((result: SegmentSwitchSuccess) => void) | undefined;
  readonly onSegmentError?: ((message: string) => void) | undefined;
  readonly createRequestId?: (() => string) | undefined;
}

export function useSegmentActions(
  {
    domainState,
    botId,
    onDispatchEnvelope,
    onGrantRequired,
    onSegmentSwitched,
    onSegmentError,
    createRequestId,
  }: SegmentActionsInput,
  projection: ConversationHeaderProjection | null,
) {
  const gt = useGT();
  const [actionPending, setActionPending] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const reportError = (message: string) => {
    setActionError(message);
    onSegmentError?.(message);
  };

  const executePlan = async (plan: SegmentPlanResult) => {
    if (plan.kind === "grantRequired") {
      setActionError(null);
      onGrantRequired?.(plan);
      return;
    }
    if (plan.kind === "unavailable") {
      reportError(formatSegmentUnavailableReason(plan.reason));
      return;
    }
    if (!onDispatchEnvelope) {
      reportError(gt("Command dispatch is unavailable."));
      return;
    }
    setActionPending(true);
    setActionError(null);
    const outcome = await dispatchSegmentEnvelope(
      onDispatchEnvelope,
      plan.envelope,
      gt("Segment action failed. Try again."),
    );
    setActionPending(false);
    if (outcome.kind === "switched") {
      onSegmentSwitched?.(outcome.result);
    } else if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
      onGrantRequired?.({
        ...toHeaderGrantBlocker(outcome, projection?.conversationId ?? null),
        pointerVersion: plan.expectedVersion,
      });
    } else if (outcome.kind === "error") {
      reportError(outcome.message);
    }
  };

  const runPlan = (
    build: (input: {
      readonly domainState: DomainProjectionState;
      readonly botId: BotId;
      readonly requestId: string | undefined;
    }) => SegmentPlanResult,
  ) => {
    if (!domainState || !botId || actionPending) return;
    void executePlan(build({ domainState, botId, requestId: createRequestId?.() }));
  };

  const handleSelectProject = (option: HeaderProjectOption) => {
    if (option.isCurrent) return;
    runPlan((input) => buildSwitchProjectPlan({ ...input, projectId: option.projectId }));
  };
  const handleReturnToProjectless = () =>
    runPlan((input) => buildSwitchProjectPlan({ ...input, projectId: null }));

  return {
    actionPending,
    actionError,
    setActionError,
    runPlan,
    handleSelectProject,
    handleReturnToProjectless,
  };
}

export function useMainMatterSwitch({
  environmentId,
  domainState,
  botId,
  projectId,
  onSegmentSwitched,
}: {
  environmentId: EnvironmentId;
  domainState: DomainProjectionState;
  botId: BotId;
  projectId: ProjectId | null;
  onSegmentSwitched?: (result: SegmentSwitchSuccess) => void;
}) {
  const gt = useGT();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const { runPlan, actionError, actionPending } = useSegmentActions(
    {
      domainState,
      botId,
      createRequestId: newExodusRequestId,
      onDispatchEnvelope: (envelope) => dispatch(environmentId, envelope),
      onSegmentSwitched,
      onGrantRequired: () => {
        toastManager.add({ type: "error", title: gt("Requires project access") });
      },
    },
    null,
  );
  return {
    actionError,
    actionPending,
    switchMatter: (matterId: string | null) =>
      runPlan((input) => buildSwitchProjectPlan({ ...input, projectId, matterId })),
  };
}
