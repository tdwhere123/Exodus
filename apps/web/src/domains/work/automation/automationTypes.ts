export type AutomationKind = "rule" | "subscription";

export type AutomationLastRunStatus =
  | "succeeded"
  | "failed"
  | "running"
  | "skipped"
  | "never"
  | "unknown";

export interface AutomationRuleSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: AutomationKind;
  readonly responsibleBotId: string | null;
  readonly responsibleBotName?: string | null;
  readonly scheduleSummary: string;
  readonly enabled: boolean;
  readonly lifecycleState?: "active" | "paused" | "awaiting_approval" | "revoked" | "unbound";
  readonly historyGap?: boolean;
  readonly lastRunStatus: AutomationLastRunStatus;
  readonly lastRunLabel?: string | null;
  readonly pendingApprovalId?: string | null;
}

export interface GlobalAutomationGroups {
  readonly botOwned: ReadonlyArray<AutomationRuleSummary>;
  readonly deterministic: ReadonlyArray<AutomationRuleSummary>;
  readonly subscriptions: ReadonlyArray<AutomationRuleSummary>;
}

export function filterAutomationsForBot(
  rules: ReadonlyArray<AutomationRuleSummary>,
  botId: string,
): ReadonlyArray<AutomationRuleSummary> {
  return rules.filter((rule) => rule.responsibleBotId === botId);
}

export function partitionGlobalAutomations(
  rules: ReadonlyArray<AutomationRuleSummary>,
): GlobalAutomationGroups {
  const botOwned: AutomationRuleSummary[] = [];
  const deterministic: AutomationRuleSummary[] = [];
  const subscriptions: AutomationRuleSummary[] = [];

  for (const rule of rules) {
    if (rule.kind === "subscription") {
      subscriptions.push(rule);
    } else if (rule.responsibleBotId !== null) {
      botOwned.push(rule);
    } else {
      deterministic.push(rule);
    }
  }

  return { botOwned, deterministic, subscriptions };
}
