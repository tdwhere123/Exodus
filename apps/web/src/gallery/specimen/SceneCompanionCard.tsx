import { useState } from "react";
import { AutomationEditorModal } from "~/domains/work/automation/AutomationEditorModal";
import type { AutomationKind } from "~/domains/work/automation/automationTypes";
import { pick } from "./i18n/localizedCopy";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import { BotAutomationsSection } from "~/domains/work/automation/BotAutomationsSection";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { workerSummaries } from "./conversation/WorkerDetail";
import { resolveEffectiveEffort, resolveModelBySlug } from "./composer/modelCatalog";
import type { SpecimenContext } from "./specimenData";

export function SpecimenAutomationEditor({
  context,
  kind,
  botId,
  onClose,
}: {
  context: Pick<SpecimenContext, "directory" | "fixtures">;
  kind: AutomationKind;
  botId?: string;
  onClose: () => void;
}) {
  const { directory, fixtures } = context;
  return (
    <AutomationEditorModal
      open
      initialKind={kind}
      initialResponsibleBotId={botId ?? null}
      bots={directory.bots
        .filter((bot) => bot.lifecycle !== "archived")
        .map((bot) => ({ id: bot.id, name: bot.displayName, portraitSrc: bot.portraitSrc ?? "" }))}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSubmit={(draft) =>
        fixtures.addRule(
          draft,
          draft.responsibleBotId
            ? (directory.profiles[draft.responsibleBotId]?.name ?? null)
            : null,
        )
      }
    />
  );
}
export function BotAutomations({ context, id }: { context: SpecimenContext; id: string }) {
  const { fixtures, directory } = context;
  const [creating, setCreating] = useState(false);
  return (
    <>
      <BotAutomationsSection
        botId={id}
        botName={directory.profiles[id]?.name ?? id}
        rules={fixtures.rules}
        onToggleEnabled={fixtures.toggleRule}
        onReviewApproval={() => {
          directory.setModal(null);
          context.toggleInbox();
        }}
        onCreateAutomation={() => setCreating(true)}
        onDraftSetupPrompt={(_, text) => {
          directory.setModal(null);
          context.selectConversation(id);
          const key = id + "/" + (context.activity.branches[id] ?? "main");
          context.setDraft(key, [context.drafts[key], text].filter(Boolean).join("\n"));
          context.setSlot(null);
        }}
      />
      {creating && (
        <SpecimenAutomationEditor
          context={context}
          kind="rule"
          botId={id}
          onClose={() => setCreating(false)}
        />
      )}
    </>
  );
}
export function SceneCompanionCard({ context }: { context: SpecimenContext }) {
  const { directory: d, models, locale } = context,
    bot = d.bot;
  if (!bot) return null;
  const p = d.profiles[bot.id]!,
    model = resolveModelBySlug(models.catalog, models.activeSlug),
    effort = resolveEffectiveEffort(model, models.effortId);
  return (
    <CompanionCard
      bot={{
        ...bot,
        portrait: (
          <PortraitStage
            src={bot.portraitSrc ?? null}
            size={44}
            shape="open"
            {...(bot.opticalCenter ? { opticalCenter: bot.opticalCenter } : {})}
            fallbackLabel={bot.displayName}
          />
        ),
        modelId: p.modelId ? model.slug : null,
        modelLabel: p.modelId
          ? model.name
          : pick({ zh: "尚未选择模型", en: "No model selected" }, locale),
        effortLabel: effort?.name[locale] ?? null,
        contextUsage: { usedTokens: 56420, limitTokens: 200000 },
        project: context.conversationProject,
        runningWorkers: bot.id === "mira" ? workerSummaries(context) : [],
        skills: [
          {
            id: "reading",
            name: pick({ zh: "阅读批注", en: "Reading notes" }, locale),
            enabled: !!p.skills.reading,
          },
        ],
        persona: { summary: p.documents.self_agreement.at(-1)!.body[locale] },
      }}
      onManageBot={() => d.configure(bot.id)}
      onSelectModel={() => d.configure(bot.id)}
      onSelectProject={() => d.configure(bot.id, "access")}
      onBindProject={() => d.configure(bot.id, "access")}
      onOpenWorker={context.openWorker}
      onOpenPersona={() => d.configure(bot.id, "persona")}
      onOpenPersonaHistory={() => d.configure(bot.id, "persona")}
      automationsSlot={<BotAutomations context={context} id={bot.id} />}
    />
  );
}
