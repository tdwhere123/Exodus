import {
  AutomationReportCardL1 as AutomationReportCardL1Schema,
  type AutomationReportCardL1 as AutomationReportCardL1Data,
} from "@exodus/contracts/automation";
import type { ObservationRuleId, WorkItemId } from "@exodus/contracts/protocol/identity";
import * as Schema from "effect/Schema";
import { T, msg, useLocale, useMessages } from "gt-react";
import { useState } from "react";

import {
  defaultRichContentRegistry,
  type RichContentRegistry,
  type RichL1CardRegistration,
} from "~/domains/conversation/rich-content/registry/richContentRegistry";
import {
  defaultInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { defaultSpaceStore, type SpaceStore } from "~/space/spaceStore";
import { cn } from "~/ui/cn";
import { ArrowSquareOut, ChatCircle, CheckCircle, Lightning, Lock } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import "./automation-connected.css";

const isAutomationReportCardL1 = Schema.is(AutomationReportCardL1Schema);

export interface AutomationReportCardL1Props {
  readonly card: AutomationReportCardL1Data;
  readonly triggerSummary?: string | null | undefined;
  readonly onInspectRule?: ((ruleId: ObservationRuleId) => void) | undefined;
  readonly onInspectWorkerRun?: ((workItemId: WorkItemId) => void) | undefined;
  readonly onReferenceInChat?:
    | ((draftText: string, card: AutomationReportCardL1Data) => void)
    | undefined;
  readonly interactionStore?: InteractionTargetStore | undefined;
  readonly spaceStore?: SpaceStore | undefined;
  readonly className?: string | undefined;
}

function formatReportTimestamp(iso: string, locale: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function buildAutomationReportChatReference(card: AutomationReportCardL1Data): string {
  const summaryPart = card.summary.trim();
  const base = `[Automation: ${card.author.label}] ${card.title}`;
  return summaryPart.length > 0 ? `${base}: ${summaryPart}` : base;
}

export function AutomationReportCardL1({
  card,
  triggerSummary,
  onInspectRule,
  onInspectWorkerRun,
  onReferenceInChat,
  interactionStore = defaultInteractionTargetStore,
  spaceStore = defaultSpaceStore,
  className,
}: AutomationReportCardL1Props) {
  const locale = useLocale();
  const t = useMessages();
  const [referencedInDraft, setReferencedInDraft] = useState(false);

  const isWithheld = card.deliveryStatus === "withheld_disclosure";
  const resolvedTrigger =
    triggerSummary && triggerSummary.trim().length > 0
      ? triggerSummary.trim()
      : `${card.source.sourceId} · r${card.source.revision}`;

  function handleInspectRule() {
    if (onInspectRule) {
      onInspectRule(card.ruleId);
      return;
    }
    spaceStore.openResourceInTemporaryLayer({ kind: "automation", ruleId: card.ruleId });
  }

  function handleInspectWorkerRun() {
    if (!card.workItemId) return;
    if (onInspectWorkerRun) {
      onInspectWorkerRun(card.workItemId);
      return;
    }
    spaceStore.openResourceInTemporaryLayer({
      kind: "background-work",
      filter: { workItemId: card.workItemId },
    });
  }

  function handleReferenceInChat() {
    const snippet = buildAutomationReportChatReference(card);
    if (onReferenceInChat) {
      onReferenceInChat(snippet, card);
    } else {
      const targetConversationId =
        interactionStore.getActiveTarget()?.conversationId ?? card.targetConversationId;
      const existingDraft = interactionStore.getDraft(targetConversationId)?.text.trim() ?? "";
      const nextDraft = existingDraft.length > 0 ? `${existingDraft}\n${snippet}` : snippet;
      interactionStore.setDraftText(targetConversationId, nextDraft);
    }
    setReferencedInDraft(true);
  }

  return (
    <article
      className={cn(className)}
      data-slot="automation-report-card"
      data-delivery-status={card.deliveryStatus}
      aria-label={t(msg("Automation report from {label}"), { label: card.author.label })}
    >
      <header data-slot="automation-report-header">
        <div data-slot="automation-report-author">
          <Badge variant="info" size="sm">
            <Lightning size={11} weight="fill" />
            <T>Automation</T>
          </Badge>
          <span data-slot="automation-report-rule-name">{card.author.label}</span>
          <span data-slot="automation-report-meta-strip" aria-hidden="true">
            ·
          </span>
          <span data-slot="automation-report-meta-strip">{resolvedTrigger}</span>
        </div>
        <time data-slot="automation-report-timestamp" dateTime={card.createdAt}>
          {formatReportTimestamp(card.createdAt, locale)}
        </time>
      </header>

      <div data-slot="automation-report-meta-strip">
        <T>Automated report · no turn started</T>
      </div>

      <h4 data-slot="automation-report-title">{card.title}</h4>

      {isWithheld ? (
        <Alert variant="warning">
          <Lock size={14} />
          <AlertTitle>
            <T>Disclosure withheld</T>
          </AlertTitle>
          <AlertDescription>
            {card.withheldReason ??
              t(
                msg(
                  "Private source details were withheld because user-private disclosure is missing or revoked.",
                ),
              )}
          </AlertDescription>
        </Alert>
      ) : (
        <p data-slot="automation-report-summary">{card.summary}</p>
      )}

      {card.evidenceRefs.length > 0 ? (
        <div data-slot="automation-report-evidence">
          <Badge variant="outline" size="sm">
            {t(msg("{count} source refs"), { count: card.evidenceRefs.length })}
          </Badge>
        </div>
      ) : null}

      <footer data-slot="automation-report-actions">
        <Button type="button" variant="outline" size="xs" onClick={handleInspectRule}>
          <ArrowSquareOut size={12} />
          <T>Inspect rule</T>
        </Button>

        {card.workItemId ? (
          <Button type="button" variant="outline" size="xs" onClick={handleInspectWorkerRun}>
            <ArrowSquareOut size={12} />
            <T>Inspect Worker run</T>
          </Button>
        ) : null}

        <Button type="button" variant="ghost" size="xs" onClick={handleReferenceInChat}>
          {referencedInDraft ? <CheckCircle size={12} /> : <ChatCircle size={12} />}
          {referencedInDraft ? <T>Added to chat draft</T> : <T>Reference in chat</T>}
        </Button>
      </footer>
    </article>
  );
}

export interface CreateAutomationReportL1Options {
  readonly interactionStore?: InteractionTargetStore | undefined;
  readonly spaceStore?: SpaceStore | undefined;
}

export function createAutomationReportL1Registration(
  options?: CreateAutomationReportL1Options,
): RichL1CardRegistration<AutomationReportCardL1Data> {
  return {
    kind: "automation_report",
    validate: isAutomationReportCardL1,
    getFallbackResource: (card) => ({
      kind: "automation",
      ruleId: card.ruleId,
    }),
    render: ({ card, context }) => (
      <AutomationReportCardL1
        card={card}
        interactionStore={options?.interactionStore}
        spaceStore={options?.spaceStore}
        onReferenceInChat={
          context?.onAction
            ? (draftText, payload) => {
                const store = options?.interactionStore ?? defaultInteractionTargetStore;
                const conversationId =
                  store.getActiveTarget()?.conversationId ?? payload.targetConversationId;
                const existing = store.getDraft(conversationId)?.text.trim() ?? "";
                store.setDraftText(
                  conversationId,
                  existing.length > 0 ? `${existing}\n${draftText}` : draftText,
                );
                context.onAction?.({
                  kind: "reference_in_chat",
                  reportId: payload.reportId,
                  ruleId: payload.ruleId,
                  draftText,
                });
              }
            : undefined
        }
      />
    ),
  };
}

export function registerAutomationReportL1Card(
  registry: RichContentRegistry = defaultRichContentRegistry,
  options?: CreateAutomationReportL1Options,
): RichContentRegistry {
  if (registry.getL1Card("automation_report") === undefined) {
    registry.registerL1Card(createAutomationReportL1Registration(options));
  }
  return registry;
}
