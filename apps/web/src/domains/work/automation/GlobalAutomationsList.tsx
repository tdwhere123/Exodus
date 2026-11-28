import { T } from "gt-react";
import type { ReactNode } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus } from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { Button } from "~/ui/primitives/button";
import { AutomationRowControls, AutomationSchedule, AutomationTitle } from "./AutomationRow";
import { type AutomationRuleSummary, partitionGlobalAutomations } from "./automationTypes";
import "./automation.css";

export type GlobalAutomationsStatus = "ready" | "loading" | "error";

export interface GlobalAutomationsListProps {
  readonly rules: ReadonlyArray<AutomationRuleSummary>;
  readonly status?: GlobalAutomationsStatus;
  readonly errorMessage?: string | undefined;
  readonly pendingToggleIds?: ReadonlySet<string>;
  readonly onToggleEnabled?: (ruleId: string, enabled: boolean) => void;
  readonly onReviewApproval?: (approvalId: string, ruleId: string) => void;
  readonly onInspectRule?: (ruleId: string) => void;
  readonly onCreateRule?: () => void;
  readonly onCreateSubscription?: () => void;
  readonly onRetry?: (() => void) | undefined;
  readonly className?: string | undefined;
}

type GlobalAutomationActions = Pick<
  GlobalAutomationsListProps,
  "onToggleEnabled" | "onReviewApproval" | "onInspectRule"
>;

function GlobalAutomationFormRow({
  rule,
  showOwner,
  togglePending,
  onInspectRule,
  ...controls
}: GlobalAutomationActions & {
  readonly rule: AutomationRuleSummary;
  readonly showOwner: boolean;
  readonly togglePending?: boolean | undefined;
}) {
  const title = <AutomationTitle rule={rule} showOwner={showOwner} />;
  return (
    <FormRow
      control={<AutomationRowControls {...controls} rule={rule} togglePending={togglePending} />}
      description={
        <span data-slot="global-automations-row-description">
          <AutomationSchedule rule={rule} />
        </span>
      }
      label={
        onInspectRule ? (
          <button
            data-slot="global-automations-inspect-trigger"
            onClick={() => onInspectRule(rule.id)}
            type="button"
          >
            {title}
          </button>
        ) : (
          title
        )
      }
    />
  );
}

function AutomationsLoading({ className }: Pick<GlobalAutomationsListProps, "className">) {
  return (
    <div
      aria-busy="true"
      className={className}
      data-slot="global-automations-list"
      data-status="loading"
    >
      <FormSection title={<T>Bot automations</T>}>
        <InsetGroup>
          {[0, 1, 2].map((index) => (
            <div data-slot="global-automations-skeleton-row" key={index}>
              <div data-slot="global-automations-skeleton-text">
                <Skeleton className="h-3.5 w-44" />
                <Skeleton className="h-3 w-64" />
              </div>
              <Skeleton className="h-4 w-7" shape="pill" />
            </div>
          ))}
        </InsetGroup>
      </FormSection>
    </div>
  );
}

function AutomationsError({
  className,
  errorMessage,
  onRetry,
}: Pick<GlobalAutomationsListProps, "className" | "errorMessage" | "onRetry">) {
  return (
    <div className={className} data-slot="global-automations-list" data-status="error" role="alert">
      <FormSection
        action={
          onRetry ? (
            <Button onClick={onRetry} size="compact" variant="outline">
              <T>Retry</T>
            </Button>
          ) : undefined
        }
        description={errorMessage ?? <T>Unable to load automations and subscriptions.</T>}
        title={<T>Automations and subscriptions</T>}
      />
    </div>
  );
}

export function GlobalAutomationsList({
  rules,
  status = "ready",
  errorMessage,
  onRetry,
  className,
  ...groupProps
}: GlobalAutomationsListProps) {
  if (status === "loading") return <AutomationsLoading className={className} />;
  if (status === "error") {
    return <AutomationsError className={className} errorMessage={errorMessage} onRetry={onRetry} />;
  }
  return (
    <div className={className} data-slot="global-automations-list" data-status="ready">
      <GlobalAutomationGroups {...groupProps} groups={partitionGlobalAutomations(rules)} />
    </div>
  );
}

function GlobalAutomationGroups({
  groups,
  onCreateRule,
  onCreateSubscription,
  ...actions
}: GlobalAutomationActions &
  Pick<GlobalAutomationsListProps, "pendingToggleIds" | "onCreateRule" | "onCreateSubscription"> & {
    readonly groups: ReturnType<typeof partitionGlobalAutomations>;
  }) {
  return (
    <>
      <GlobalAutomationGroup
        {...actions}
        action={
          onCreateRule ? (
            <CreateAutomationAction onClick={onCreateRule}>
              <T>New rule</T>
            </CreateAutomationAction>
          ) : undefined
        }
        empty={<T>No Bot automations configured.</T>}
        group="bot-owned"
        rules={groups.botOwned}
        title={<T>Bot automations</T>}
      />
      <GlobalAutomationGroup
        {...actions}
        empty={<T>No deterministic rules configured.</T>}
        group="deterministic"
        rules={groups.deterministic}
        title={<T>Deterministic rules</T>}
      />
      <GlobalAutomationGroup
        {...actions}
        action={
          onCreateSubscription ? (
            <CreateAutomationAction onClick={onCreateSubscription}>
              <T>Subscribe</T>
            </CreateAutomationAction>
          ) : undefined
        }
        empty={<T>No active observation subscriptions.</T>}
        group="subscriptions"
        rules={groups.subscriptions}
        title={<T>Observation subscriptions</T>}
      />
    </>
  );
}

function GlobalAutomationGroup({
  group,
  title,
  action,
  empty,
  rules,
  pendingToggleIds,
  ...actions
}: GlobalAutomationActions &
  Pick<GlobalAutomationsListProps, "rules" | "pendingToggleIds"> & {
    readonly group: "bot-owned" | "deterministic" | "subscriptions";
    readonly title: ReactNode;
    readonly action?: ReactNode;
    readonly empty: ReactNode;
  }) {
  return (
    <FormSection action={action} data-group={group} title={title}>
      <InsetGroup>
        {rules.length > 0 ? (
          rules.map((rule) => (
            <GlobalAutomationFormRow
              {...actions}
              key={rule.id}
              rule={rule}
              showOwner={group === "bot-owned"}
              togglePending={pendingToggleIds?.has(rule.id)}
            />
          ))
        ) : (
          <div data-slot="global-automations-empty-row">{empty}</div>
        )}
      </InsetGroup>
    </FormSection>
  );
}

function CreateAutomationAction({
  children,
  onClick,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
}) {
  return (
    <Button onClick={onClick} size="compact" variant="ghost-muted">
      <Plus aria-hidden="true" size={14} weight="regular" />
      {children}
    </Button>
  );
}
