import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Lock, LockOpen, PencilSimple, ShieldCheck, Trash, Warning } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { AutomationRow } from "../AutomationRow";
import {
  RuleDetailsRow,
  SECTION_SENTINEL_NONE,
  type AutomationSectionHandlers,
} from "./AutomationRuleRowConnected";
import type {
  BotAutomationGroup,
  ProjectedObservationSubscription,
  UnassignedAutomationGroup,
} from "./automationProjection";

export type { AutomationSectionHandlers } from "./AutomationRuleRowConnected";

function SubscriptionDetailsRow({
  sub,
  handlers,
}: {
  readonly sub: ProjectedObservationSubscription;
  readonly handlers: AutomationSectionHandlers;
}) {
  const t = useMessages();
  const [selectedBotId, setSelectedBotId] = useState<string>(
    handlers.activeBots[0]?.id ?? SECTION_SENTINEL_NONE,
  );
  const isBusy = handlers.pendingKeys.has(sub.subscriptionId);
  const activeDisclosures = sub.disclosureGrants.filter((entry) => entry.revokedAt === null);

  const botOptions = [
    { value: SECTION_SENTINEL_NONE, label: t(msg("Select Bot to disclose")) },
    ...handlers.activeBots.map((bot) => ({ value: bot.id, label: bot.name })),
  ];

  return (
    <div
      data-slot="connected-automations-row-shell"
      data-subscription-id={sub.subscriptionId}
      data-lifecycle-state={sub.lifecycleState}
    >
      <AutomationRow
        rule={sub.summary}
        showOwner={false}
        togglePending={isBusy}
        onToggleEnabled={(_, enabled) => handlers.onToggleSubscription(sub, enabled)}
        onInspectRule={() => handlers.onEditSubscription(sub)}
      />

      <div data-slot="connected-automations-row-tags">
        <Badge variant="outline" size="sm">
          {sub.ownerKind}
        </Badge>

        {sub.historyGap ? (
          <Badge variant="warning" size="sm" data-testid={`history-gap-${sub.subscriptionId}`}>
            <Warning size={10} />
            {sub.historyGapReason
              ? t(msg("History gap: {reason}"), { reason: sub.historyGapReason })
              : t(msg("History gap"))}
          </Badge>
        ) : null}

        {activeDisclosures.map((disclosure) => {
          const targetBotName =
            handlers.activeBots.find((b) => b.id === disclosure.targetBotId)?.name ??
            disclosure.targetBotId;
          return (
            <Button
              key={disclosure.disclosureId}
              type="button"
              variant="ghost-muted"
              size="xs"
              disabled={handlers.pendingKeys.has(disclosure.disclosureId)}
              onClick={() => handlers.onRevokeDisclosure(disclosure.disclosureId)}
            >
              <Lock size={12} />
              {t(msg("Revoke disclosure: {name}"), { name: targetBotName })}
            </Button>
          );
        })}

        {sub.ownerKind === "user_private" &&
        sub.status === "active" &&
        handlers.activeBots.length > 0 ? (
          <div data-slot="connected-automations-disclosure-grant">
            <Select<string>
              value={selectedBotId}
              onValueChange={(next) => {
                if (next !== null) setSelectedBotId(next);
              }}
              items={botOptions}
              disabled={isBusy}
            >
              <SelectTrigger size="sm" aria-label={t(msg("Target Bot for disclosure"))}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {botOptions.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isBusy || selectedBotId === SECTION_SENTINEL_NONE}
              onClick={() => {
                if (selectedBotId !== SECTION_SENTINEL_NONE) {
                  handlers.onGrantDisclosure(sub, selectedBotId as BotId);
                }
              }}
            >
              <LockOpen size={12} />
              <T>Grant disclosure</T>
            </Button>
          </div>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={isBusy || sub.status === "deleted" || sub.status === "revoked"}
          onClick={() => handlers.onEditSubscription(sub)}
        >
          <PencilSimple size={12} />
          <T>Edit</T>
        </Button>

        {sub.status !== "deleted" ? (
          <Button
            type="button"
            variant="destructive-outline"
            size="xs"
            disabled={isBusy}
            onClick={() => handlers.onDeleteSubscription(sub)}
          >
            <Trash size={12} />
            <T>Delete</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function BotAutomationGroupSection({
  group,
  handlers,
}: {
  readonly group: BotAutomationGroup;
  readonly handlers: AutomationSectionHandlers;
}) {
  const t = useMessages();
  const grantBusy = handlers.pendingKeys.has(`grant:${group.botId}`);

  return (
    <FormSection
      data-automation-group={group.botId}
      title={
        <span data-slot="connected-automations-bot-heading">
          <NeighborAvatar
            avatar={group.botAvatar}
            name={group.botName}
            size={20}
            shape="soft-round"
            decorative
          />
          <span>{group.botName}</span>
          {!group.botActive ? (
            <Badge variant="outline" size="sm">
              {group.botLifecycle}
            </Badge>
          ) : null}
          {group.pendingApprovalCount > 0 ? (
            <Badge variant="warning" size="sm">
              {t(msg("{count} awaiting approval"), { count: group.pendingApprovalCount })}
            </Badge>
          ) : null}
        </span>
      }
    >
      <div
        data-slot="connected-automations-grant-row"
        data-testid={`bot-grant-strip-${group.botId}`}
      >
        <div data-slot="connected-automations-grant-title">
          <ShieldCheck size={14} />
          <span>
            {group.activeContinuousGrant
              ? t(msg("Continuous execution grant active (rev {rev})"), {
                  rev: group.activeContinuousGrant.revision,
                })
              : t(msg("No active continuous execution grant"))}
          </span>
        </div>
        <div data-slot="connected-automations-inline-buttons">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!group.botActive || grantBusy}
            onClick={() => handlers.onApproveContinuousGrant(group)}
          >
            {group.activeContinuousGrant ? <T>Renew grant</T> : <T>Approve continuous grant</T>}
          </Button>
          {group.activeContinuousGrant ? (
            <Button
              type="button"
              variant="destructive-outline"
              size="xs"
              disabled={grantBusy}
              onClick={() => {
                if (group.activeContinuousGrant) {
                  handlers.onRevokeContinuousGrant(group.activeContinuousGrant.grantId, group);
                }
              }}
            >
              <T>Revoke grant</T>
            </Button>
          ) : null}
        </div>
      </div>

      {group.rules.length > 0 || group.subscriptions.length > 0 ? (
        <InsetGroup>
          {group.rules.map((rule) => (
            <RuleDetailsRow
              key={rule.ruleId}
              item={rule}
              groupGrantId={group.activeContinuousGrant?.grantId ?? null}
              groupObj={group}
              handlers={handlers}
            />
          ))}
          {group.subscriptions.map((sub) => (
            <SubscriptionDetailsRow key={sub.subscriptionId} sub={sub} handlers={handlers} />
          ))}
        </InsetGroup>
      ) : (
        <div data-slot="connected-automations-empty">
          <T>No automations bound to this Bot yet.</T>
        </div>
      )}
    </FormSection>
  );
}

export function UnassignedAutomationGroupSection({
  group,
  handlers,
}: {
  readonly group: UnassignedAutomationGroup;
  readonly handlers: AutomationSectionHandlers;
}) {
  if (group.deterministicRules.length === 0 && group.standaloneSubscriptions.length === 0) {
    return null;
  }

  return (
    <FormSection
      data-automation-group="unassigned"
      title={group.label}
      description={
        <T>
          Deterministic workflows and standalone environment subscriptions without a responsible
          Bot.
        </T>
      }
    >
      <InsetGroup>
        {group.deterministicRules.map((rule) => (
          <RuleDetailsRow key={rule.ruleId} item={rule} groupGrantId={null} handlers={handlers} />
        ))}
        {group.standaloneSubscriptions.map((sub) => (
          <SubscriptionDetailsRow key={sub.subscriptionId} sub={sub} handlers={handlers} />
        ))}
      </InsetGroup>
    </FormSection>
  );
}
