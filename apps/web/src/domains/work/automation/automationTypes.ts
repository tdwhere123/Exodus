import { publicFeedTarget } from "@exodus/contracts/observation";

export type AutomationKind = "rule" | "subscription";

export type PageProposal =
  | { readonly examples: readonly [string, string]; readonly titleIncludes?: string }
  | { readonly regionText: string };

export type PageSelection =
  | { readonly examples: readonly [string, string]; readonly titles: readonly [string, string] }
  | { readonly regionText: string };

// The same small, public draft can cross Main in either direction. Host selectors,
// subscription identities and any request for authority stay out of this format.
export function publicPageDraft(
  value: unknown,
): { feedUrl: string; proposal: PageProposal } | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("feedUrl" in value) ||
    typeof value.feedUrl !== "string"
  )
    return;
  const feedUrl = publicFeedTarget(value.feedUrl);
  const fields = Object.keys(value).length;
  if (!feedUrl) return;
  if ("regionText" in value) {
    const { regionText } = value;
    if (
      fields !== 2 ||
      typeof regionText !== "string" ||
      !regionText.trim() ||
      regionText.length > 256
    )
      return;
    return { feedUrl, proposal: { regionText } };
  }
  if (!("examples" in value) || !Array.isArray(value.examples) || value.examples.length !== 2)
    return;
  const [first, second] = value.examples.map((url: unknown) =>
    typeof url === "string" ? publicFeedTarget(url) : undefined,
  );
  if (!first || !second || first === second || first === feedUrl || second === feedUrl) return;
  const { origin } = new URL(feedUrl);
  if (new URL(first).origin !== origin || new URL(second).origin !== origin) return;
  const examples = [first, second] as const;
  if (fields === 2) return { feedUrl, proposal: { examples } };
  if (fields !== 3 || !("titleIncludes" in value) || typeof value.titleIncludes !== "string")
    return;
  const titleIncludes = value.titleIncludes.trim();
  if (!titleIncludes || titleIncludes.length > 160) return;
  return { feedUrl, proposal: { examples, titleIncludes } };
}

export interface AutomationEditorDraft {
  readonly kind: AutomationKind;
  readonly title: string;
  readonly triggerPreset: "weekday_morning" | "hourly" | "pr_issue_event" | "webhook";
  readonly scheduleSummary: string;
  readonly responsibleBotId: string | null;
  readonly deliveryMode: "activity_only" | "report_to_chat";
}

export interface AutomationEditorModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialKind?: AutomationKind;
  readonly initialResponsibleBotId?: string | null;
  readonly bots: readonly {
    readonly id: string;
    readonly name: string;
    readonly portraitSrc?: string;
  }[];
  readonly onSubmit: (draft: AutomationEditorDraft) => void;
}

export type AutomationLastRunStatus =
  | "succeeded"
  | "failed"
  | "running"
  | "skipped"
  | "never"
  | "unknown";

export interface AutomationRuleSummary {
  readonly matterId?: string | undefined;
  readonly proposedMatterId?: string | null | undefined;
  readonly proposedEventHandlingLabel?: string | undefined;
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
