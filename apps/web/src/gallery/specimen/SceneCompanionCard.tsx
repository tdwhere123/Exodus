import { pick } from "./i18n/localizedCopy";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import { BotAutomationsSection } from "~/domains/work/automation/BotAutomationsSection";
import { workerSummaries } from "./conversation/WorkerDetail";
import { resolveEffectiveEffort, resolveModelBySlug } from "./composer/modelCatalog";
import type { SpecimenContext } from "./specimenData";

export function BotAutomations({ context, id }: { context: SpecimenContext; id: string }) {
  const { fixtures, directory } = context;
  return (
    <BotAutomationsSection
      botId={id}
      botName={directory.profiles[id]?.name ?? id}
      rules={fixtures.rules}
      onToggleEnabled={fixtures.toggleRule}
      onReviewApproval={() => {
        directory.setModal(null);
        context.toggleInbox();
      }}
      onCreateAutomation={() => {
        directory.setModal(null);
        fixtures.setCreateRuleFor(id);
        context.onOpenSettingsSection("automations");
      }}
      onDraftSetupPrompt={(_, text) => {
        directory.setModal(null);
        context.selectConversation(id);
        const key = id + "/" + (context.activity.branches[id] ?? "main");
        context.setDraft(key, [context.drafts[key], text].filter(Boolean).join("\n"));
        context.setSlot(null);
      }}
    />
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
        modelLabel: p.modelId
          ? model.name
          : pick({ zh: "尚未选择模型", en: "No model selected" }, locale),
        effortLabel: effort?.name[locale] ?? null,
        contextUsage: { usedTokens: 56420, limitTokens: 200000 },
        project:
          bot.id === "mira" && p.grants.exodus
            ? (context.fixtures.projects.find((project) => project.id === "exodus") ?? null)
            : null,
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
