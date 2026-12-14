import { T } from "gt-react";
import { createContext, useContext, type ReactNode } from "react";

import { cn } from "~/ui/cn";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Plus } from "~/ui/icons";
import { Skeleton } from "~/ui/layout/skeleton";
import { Button } from "~/ui/primitives/button";
import { AutomationRowControls, AutomationSchedule, AutomationTitle } from "./AutomationRow";
import { type AutomationRuleSummary, partitionGlobalAutomations } from "./automationTypes";
import "./automation.css";

/** Settings owns the page heading; standalone resources retain their own chrome. */
export const AutomationSettingsContext = createContext<"automations" | "observation" | null>(null);

export type GlobalAutomationsStatus = "ready" | "loading" | "error";

export interface GlobalAutomationsToolbarProps {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
}

export interface GlobalAutomationsListProps {
  readonly rules: ReadonlyArray<AutomationRuleSummary>;
  readonly status?: GlobalAutomationsStatus | undefined;
  readonly errorMessage?: string | undefined;
  readonly pendingToggleIds?: ReadonlySet<string> | undefined;
  readonly onToggleEnabled?: ((ruleId: string, enabled: boolean) => void) | undefined;
  readonly onReviewApproval?: ((approvalId: string, ruleId: string) => void) | undefined;
  readonly onInspectRule?: ((ruleId: string) => void) | undefined;
  readonly onCreateRule?: (() => void) | undefined;
  readonly onCreateSubscription?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly toolbar?: GlobalAutomationsToolbarProps | undefined;
  readonly banners?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
  readonly container?: string | undefined;
  readonly hidden?: boolean | undefined;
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

function AutomationsLoadingContent() {
  return (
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
  );
}

function AutomationsErrorContent({
  errorMessage,
  onRetry,
}: Pick<GlobalAutomationsListProps, "errorMessage" | "onRetry">) {
  return (
    <div role="alert">
      <FormSection
        action={
          onRetry ? (
            <Button onClick={onRetry} size="compact" variant="secondary">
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

export function GlobalAutomationSections({
  rules,
  pendingToggleIds,
  onToggleEnabled,
  onReviewApproval,
  onInspectRule,
  onCreateRule,
  onCreateSubscription,
}: Pick<
  GlobalAutomationsListProps,
  | "rules"
  | "pendingToggleIds"
  | "onToggleEnabled"
  | "onReviewApproval"
  | "onInspectRule"
  | "onCreateRule"
  | "onCreateSubscription"
>) {
  return (
    <GlobalAutomationGroups
      groups={partitionGlobalAutomations(rules)}
      pendingToggleIds={pendingToggleIds}
      onToggleEnabled={onToggleEnabled}
      onReviewApproval={onReviewApproval}
      onInspectRule={onInspectRule}
      onCreateRule={onCreateRule}
      onCreateSubscription={onCreateSubscription}
    />
  );
}

export function GlobalAutomationsList({
  rules,
  status = "ready",
  errorMessage,
  onRetry,
  toolbar,
  banners,
  children,
  container,
  hidden,
  className,
  ...groupProps
}: GlobalAutomationsListProps) {
  const embeddedInSettings = useContext(AutomationSettingsContext);
  const hasChrome = Boolean(toolbar || banners);
  return (
    <section
      aria-busy={status === "loading" ? "true" : undefined}
      className={cn(className)}
      data-container={container}
      data-has-chrome={hasChrome ? "" : undefined}
      data-slot="global-automations-list"
      data-status={status}
      hidden={hidden ? true : undefined}
    >
      {toolbar ? (
        <div data-slot="global-automations-toolbar">
          <div data-slot="global-automations-titlegroup">
            {!embeddedInSettings ? (
              <h2 data-slot="global-automations-heading">{toolbar.title}</h2>
            ) : null}
            {toolbar.subtitle ? (
              <p data-slot="global-automations-subtitle">{toolbar.subtitle}</p>
            ) : null}
          </div>
          {toolbar.actions ? (
            <div data-slot="global-automations-actions">{toolbar.actions}</div>
          ) : null}
        </div>
      ) : null}

      {banners ? <div data-slot="global-automations-banners">{banners}</div> : null}

      {status === "loading" ? (
        <AutomationsLoadingContent />
      ) : status === "error" ? (
        <AutomationsErrorContent errorMessage={errorMessage} onRetry={onRetry} />
      ) : (
        (children ?? <GlobalAutomationSections {...groupProps} rules={rules} />)
      )}
    </section>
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
  const surface = useContext(AutomationSettingsContext);
  return (
    <>
      {surface !== "observation" && (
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
        </>
      )}
      {surface !== "automations" && (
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
      )}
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

export { WorkspaceMonitoringSettings } from "./monitoring/WorkspaceMonitoringSettings";
