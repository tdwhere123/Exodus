import type { BotId } from "@exodus/contracts/protocol/identity";
import { T, msg, useMessages } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Lock, LockOpen, PencilSimple, Plus, Trash, Warning } from "~/ui/icons";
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
import "../automation.css";

export type { AutomationSectionHandlers } from "./AutomationRuleRowConnected";

export function ObservationSubscriptions({
  subscriptions,
  handlers,
  onCreate,
}: {
  readonly subscriptions: readonly ProjectedObservationSubscription[];
  readonly handlers: AutomationSectionHandlers;
  readonly onCreate: () => void;
}) {
  return (
    <FormSection
      title={<T>Observation subscriptions</T>}
      action={
        <Button size="xs" variant="ghost-muted" onClick={onCreate}>
          <Plus size={12} />
          <T>Subscribe</T>
        </Button>
      }
    >
      {subscriptions.length ? (
        <InsetGroup>
          {subscriptions.map((sub) => (
            <SubscriptionDetailsRow
              key={sub.subscriptionId}
              sub={sub}
              handlers={handlers}
              showOwner
            />
          ))}
        </InsetGroup>
      ) : (
        <p data-slot="settings-automation-empty">
          <T>No active observation subscriptions.</T>
        </p>
      )}
    </FormSection>
  );
}

function SubscriptionDetailsRow({
  sub,
  handlers,
  showOwner = false,
}: {
  readonly sub: ProjectedObservationSubscription;
  readonly handlers: AutomationSectionHandlers;
  readonly showOwner?: boolean;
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
      data-slot="automation-row-shell"
      data-subscription-id={sub.subscriptionId}
      data-lifecycle-state={sub.lifecycleState}
    >
      <AutomationRow
        rule={sub.summary}
        showOwner={showOwner}
        togglePending={isBusy}
        onToggleEnabled={(_, enabled) => handlers.onToggleSubscription(sub, enabled)}
        onInspectRule={() => handlers.onEditSubscription(sub)}
      />

      <div data-slot="automation-row-tags">
        <Badge variant="secondary" size="sm">
          {
            {
              user_private: t(msg("Personal (disclosure gated)")),
              project: t(msg("Project workspace")),
              bot_private: t(msg("Bot private")),
              room: t(msg("Shared room")),
            }[sub.ownerKind]
          }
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
          <div data-slot="automation-disclosure-grant">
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
              variant="secondary"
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
          variant="ghost-muted"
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
            variant="ghost-destructive"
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
        <span data-slot="automation-bot-heading">
          <NeighborAvatar
            avatar={group.botAvatar}
            name={group.botName}
            size={20}
            shape="soft-round"
            decorative
          />
          <span>{group.botName}</span>
          {!group.botActive ? (
            <Badge variant="secondary" size="sm">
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
      {(!group.rules.length ||
        group.rules.some((rule) => rule.executorKind === "bot_worker") ||
        group.activeContinuousGrant) && (
        <div data-slot="automation-grant-row" data-testid={`bot-grant-strip-${group.botId}`}>
          <div data-slot="automation-grant-title">
            <span
              aria-hidden="true"
              data-active={group.activeContinuousGrant ? "true" : "false"}
              data-slot="automation-grant-dot"
            />
            <span>
              {group.activeContinuousGrant
                ? t(msg("Continuous execution grant active (rev {rev})"), {
                    rev: group.activeContinuousGrant.revision,
                  })
                : t(msg("No active continuous execution grant"))}
            </span>
          </div>
          <div data-slot="automation-inline-buttons">
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={!group.botActive || grantBusy}
              onClick={() => handlers.onApproveContinuousGrant(group)}
            >
              {group.activeContinuousGrant ? <T>Renew grant</T> : <T>Approve continuous grant</T>}
            </Button>
            {group.activeContinuousGrant ? (
              <Button
                type="button"
                variant="ghost-destructive"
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
      )}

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
        <div data-slot="automation-group-empty">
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
    <FormSection data-automation-group="unassigned" title={group.label}>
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
