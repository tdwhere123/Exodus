import { msg, T, useGT, useMessages, Var } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { CaretDown, ChatCircleDots, Lightning, Plus } from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Skeleton } from "~/ui/layout/skeleton";
import { FloatingDetailsControl } from "~/ui/overlays/FloatingDetailsCard";
import { Button } from "~/ui/primitives/button";
import { AutomationRow } from "./AutomationRow";
import { type AutomationRuleSummary, filterAutomationsForBot } from "./automationTypes";
import "./automation.css";

export type BotAutomationsStatus = "ready" | "loading" | "error";

export interface BotAutomationsSectionProps {
  readonly botId: string;
  readonly botName: string;
  readonly rules: ReadonlyArray<AutomationRuleSummary>;
  readonly status?: BotAutomationsStatus;
  readonly errorMessage?: string;
  readonly defaultExpanded?: boolean;
  readonly pendingToggleIds?: ReadonlySet<string>;
  readonly onToggleEnabled?: (ruleId: string, enabled: boolean) => void;
  readonly onReviewApproval?: (approvalId: string, ruleId: string) => void;
  readonly onInspectRule?: (ruleId: string) => void;
  readonly onCreateAutomation?: ((botId: string) => void) | undefined;
  readonly onDraftSetupPrompt?: ((botId: string, draftText: string) => void) | undefined;
  readonly onRetry?: () => void;
  readonly className?: string;
}

const AUTOMATION_SETUP_DRAFT_TEMPLATE = msg("Help me set up an automation for {botName}: ");

export function buildAutomationSetupDraft(botName: string, resolve: MessageResolver = m): string {
  return resolve(AUTOMATION_SETUP_DRAFT_TEMPLATE, { botName });
}

export function BotAutomationsSection({
  botId,
  botName,
  rules,
  status = "ready",
  defaultExpanded = false,
  onCreateAutomation,
  onDraftSetupPrompt,
  className,
  ...listProps
}: BotAutomationsSectionProps) {
  const botRules = status === "ready" ? filterAutomationsForBot(rules, botId) : [];
  const hasPendingApproval =
    Boolean(listProps.onReviewApproval) && botRules.some((rule) => Boolean(rule.pendingApprovalId));

  return (
    <div className={className} data-slot="bot-automations-section" data-status={status}>
      <Collapsible defaultOpen={defaultExpanded}>
        <BotAutomationsTrigger
          count={status === "ready" ? botRules.length : undefined}
          hasPendingApproval={hasPendingApproval}
        />
        <CollapsiblePanel data-slot="bot-automations-panel">
          <div data-slot="bot-automations-body">
            <BotAutomationRules {...listProps} rules={botRules} status={status} />
            {status !== "loading" && (onCreateAutomation || onDraftSetupPrompt) ? (
              <BotAutomationActions
                botId={botId}
                botName={botName}
                onCreateAutomation={onCreateAutomation}
                onDraftSetupPrompt={onDraftSetupPrompt}
              />
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function BotAutomationsTrigger({
  count,
  hasPendingApproval,
}: {
  readonly count?: number | undefined;
  readonly hasPendingApproval: boolean;
}) {
  const gt = useGT();
  return (
    <CollapsibleTrigger
      render={
        <FloatingDetailsControl
          aria-label={
            hasPendingApproval
              ? gt("Automations {count}, approval needed", { count: count ?? 0 })
              : undefined
          }
          data-slot="bot-automations-trigger"
          part="row"
        />
      }
    >
      <Lightning aria-hidden="true" size={15} weight="regular" />
      <span data-slot="bot-automations-label">
        <T>Automations</T>
        {count === undefined ? null : (
          <span data-ex-tabular="" data-slot="bot-automations-count">
            · {count}
          </span>
        )}
      </span>
      {hasPendingApproval ? (
        <span aria-hidden="true" data-slot="bot-automations-pending-dot" />
      ) : null}
      <CaretDown
        aria-hidden="true"
        data-slot="bot-automations-chevron"
        size={14}
        weight="regular"
      />
    </CollapsibleTrigger>
  );
}

function BotAutomationRules({
  status,
  errorMessage,
  rules,
  pendingToggleIds,
  onInspectRule,
  onReviewApproval,
  onToggleEnabled,
  onRetry,
}: Omit<
  BotAutomationsSectionProps,
  | "botId"
  | "botName"
  | "defaultExpanded"
  | "onCreateAutomation"
  | "onDraftSetupPrompt"
  | "className"
>) {
  if (status === "loading") {
    return (
      <div aria-busy="true" data-slot="bot-automations-skeletons">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  if (status === "error") {
    return (
      <div data-slot="bot-automations-error" role="alert">
        <span>{errorMessage ?? <T>Unable to load automations.</T>}</span>
        {onRetry ? (
          <div>
            <Button onClick={onRetry} size="compact" variant="secondary">
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  if (rules.length === 0) {
    return (
      <div data-slot="bot-automations-empty">
        <T>No automations yet</T>
      </div>
    );
  }
  return rules.map((rule) => (
    <AutomationRow
      key={rule.id}
      onInspectRule={onInspectRule}
      onReviewApproval={onReviewApproval}
      onToggleEnabled={onToggleEnabled}
      rule={rule}
      togglePending={pendingToggleIds?.has(rule.id)}
    />
  ));
}

function BotAutomationActions({
  botId,
  botName,
  onCreateAutomation,
  onDraftSetupPrompt,
}: Pick<
  BotAutomationsSectionProps,
  "botId" | "botName" | "onCreateAutomation" | "onDraftSetupPrompt"
>) {
  const resolveMessage = useMessages();
  return (
    <div data-slot="bot-automations-footer">
      {onCreateAutomation ? (
        <button
          data-slot="bot-automations-footer-action"
          onClick={() => onCreateAutomation(botId)}
          type="button"
        >
          <Plus aria-hidden="true" size={14} weight="regular" />
          <T>New</T>
        </button>
      ) : null}
      {onDraftSetupPrompt ? (
        <button
          data-slot="bot-automations-footer-action"
          onClick={() =>
            onDraftSetupPrompt(botId, buildAutomationSetupDraft(botName, resolveMessage))
          }
          type="button"
        >
          <ChatCircleDots aria-hidden="true" size={14} weight="regular" />
          <span>
            <T>
              Ask <Var>{botName}</Var> to set up
            </T>
          </span>
        </button>
      ) : null}
    </div>
  );
}
