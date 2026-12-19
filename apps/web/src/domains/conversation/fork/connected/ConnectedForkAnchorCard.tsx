import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ForkAnchorL1 } from "@exodus/contracts/conversation";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import type { ReactNode } from "react";

import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useExodusDomainProjection } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";

import { ForkAnchorCard } from "../ForkAnchorCard";
import { projectForkAnchorCardState } from "./forkController";
import "../fork.css";

const FORK_ANCHOR_L1_CARD_KIND = "fork_cut_point" as const;

const isForkAnchorL1Card = Schema.is(ForkAnchorL1);

export interface ForkAnchorL1Context {
  readonly onAction?: ((action: unknown) => void) | undefined;
}

export interface ForkAnchorL1Registration {
  readonly kind: typeof FORK_ANCHOR_L1_CARD_KIND;
  readonly validate: (card: unknown) => card is ForkAnchorL1;
  readonly render: (props: {
    readonly card: ForkAnchorL1;
    readonly context: ForkAnchorL1Context;
  }) => ReactNode;
}

export interface ConnectedForkAnchorCardProps {
  readonly anchor: ForkAnchorL1;
  readonly domainState?: DomainProjectionState | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly turnCount?: number | undefined;
  readonly forkThread?: Pick<OrchestrationV2ThreadProjection, "runs"> | null | undefined;
  readonly modelLabel?: string | undefined;
  readonly onOpenForkLayer?:
    | ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void)
    | undefined;
  readonly onContinueWithSummary?: ((anchor: ForkAnchorL1) => void) | undefined;
}

function ForkAnchorCardContent({
  anchor,
  domainState,
  turnCount,
  forkThread,
  modelLabel: modelLabelOverride,
  onOpenForkLayer,
  onContinueWithSummary,
}: Omit<ConnectedForkAnchorCardProps, "environmentId">) {
  const gt = useGT();
  const projected = projectForkAnchorCardState({
    anchor,
    domainState,
    turnCount,
    forkThread,
    fallbackModelLabel: modelLabelOverride ?? gt("Inherited model"),
  });

  return (
    <div
      data-slot="connected-fork-anchor"
      data-fork-conversation-id={projected.forkConversationId}
      data-fork-anchor-id={projected.anchorId}
      data-branch-rail-node-id={projected.branchRailNodeId}
      data-origin-cut-run-id={projected.originCutRunId ?? undefined}
      data-origin-display-order={projected.displayOrder}
      data-fork-mode={projected.mode}
      data-fork-status={projected.status}
    >
      <ForkAnchorCard
        title={projected.title}
        turnCount={projected.turnCount}
        statusLabel={
          projected.status === "active"
            ? projected.modeLabel
            : `${projected.modeLabel} · ${projected.statusLabel}`
        }
        modelLabel={modelLabelOverride ?? projected.modelLabel}
        onOpenFork={() => onOpenForkLayer?.(projected.forkConversationId, anchor)}
      />
      {projected.status === "failed" && onContinueWithSummary ? (
        <div data-slot="connected-fork-anchor-recovery" role="status">
          <span>
            <T>Native Fork failed at cut point.</T>
          </span>
          <Button size="compact" variant="secondary" onClick={() => onContinueWithSummary(anchor)}>
            <T>Continue with summary</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function LiveConnectedForkAnchorCard({
  environmentId: environmentIdProp,
  ...props
}: Omit<ConnectedForkAnchorCardProps, "domainState">) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId =
    environmentIdProp === undefined ? primaryEnvironmentId : environmentIdProp;
  const domain = useExodusDomainProjection(targetEnvironmentId, ["bots", "forks"]);

  return <ForkAnchorCardContent {...props} domainState={domain.state} />;
}

export function ConnectedForkAnchorCard(props: ConnectedForkAnchorCardProps) {
  if (props.domainState !== undefined) {
    return (
      <ForkAnchorCardContent
        anchor={props.anchor}
        domainState={props.domainState}
        turnCount={props.turnCount}
        forkThread={props.forkThread}
        modelLabel={props.modelLabel}
        onOpenForkLayer={props.onOpenForkLayer}
        onContinueWithSummary={props.onContinueWithSummary}
      />
    );
  }
  return (
    <LiveConnectedForkAnchorCard
      anchor={props.anchor}
      environmentId={props.environmentId}
      turnCount={props.turnCount}
      forkThread={props.forkThread}
      modelLabel={props.modelLabel}
      onOpenForkLayer={props.onOpenForkLayer}
      onContinueWithSummary={props.onContinueWithSummary}
    />
  );
}

export function createForkAnchorL1Registration(options?: {
  readonly domainState?: DomainProjectionState | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly onOpenForkLayer?:
    | ((forkConversationId: ConversationId, anchor: ForkAnchorL1) => void)
    | undefined;
  readonly onContinueWithSummary?: ((anchor: ForkAnchorL1) => void) | undefined;
}): ForkAnchorL1Registration {
  return {
    kind: FORK_ANCHOR_L1_CARD_KIND,
    validate: isForkAnchorL1Card,
    render: ({ card, context }) => (
      <ConnectedForkAnchorCard
        anchor={card}
        domainState={options?.domainState}
        environmentId={options?.environmentId}
        onOpenForkLayer={(forkConversationId, anchor) => {
          options?.onOpenForkLayer?.(forkConversationId, anchor);
          context.onAction?.({
            type: "open_fork_layer",
            forkConversationId,
            anchor,
          });
        }}
        onContinueWithSummary={
          options?.onContinueWithSummary
            ? (anchor) => options.onContinueWithSummary?.(anchor)
            : undefined
        }
      />
    ),
  };
}
