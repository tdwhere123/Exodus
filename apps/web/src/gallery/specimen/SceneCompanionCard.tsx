import { useState, type RefObject } from "react";
import { type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { CompanionCard } from "~/domains/relations/companion/CompanionCard";
import { BotAutomationsSection } from "~/domains/work/automation/BotAutomationsSection";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { resolveExodusThemeAttributes } from "~/ui/theme";
import { resolveModelBySlug, resolveEffectiveEffort } from "./composer/modelCatalog";
import { neighbor, type SpecimenContext } from "./specimenData";
import { pick } from "./i18n/localizedCopy";

export function SceneCompanionCard({
  context,
  contactId,
  container,
}: {
  context: SpecimenContext;
  contactId: NeighborAvatarId;
  container: RefObject<HTMLElement | null>;
}) {
  const { fixtures, models, locale } = context;
  const [personaHistoryOpen, setPersonaHistoryOpen] = useState(false);
  const entry = neighbor(contactId);
  const project = fixtures.projects.find((p) => p.id === models.activeProjectId);
  const model = resolveModelBySlug(models.catalog, models.activeSlug);
  const effort = resolveEffectiveEffort(model, models.effortId);
  const effortLabel =
    effort &&
    (locale === "zh"
      ? { off: "关闭", low: "低", medium: "中", high: "高", max: "最高" }[effort.id]
      : effort.name.en);
  const personaSummary = pick(
    { zh: "喜欢把复杂的想法讲清楚。", en: "Makes complex ideas easier to follow." },
    locale,
  );
  return (
    <>
      <CompanionCard
        bot={{
          id: contactId,
          displayName: entry.displayName,
          portraitSrc: entry.headshot.src,
          statusSubtitle: pick({ zh: "在线", en: "Online" }, locale),
          modelLabel: model.name,
          effortLabel,
          contextUsage: { usedTokens: 56420, limitTokens: 200000 },
          project: project ?? null,
          runningWorkers: fixtures.runningTasks
            .filter((task) => task.botId === contactId)
            .map((task) => ({ ...task, state: "running" })),
          skills: [
            {
              id: "reading",
              name: pick({ zh: "阅读批注", en: "Reading notes" }, locale),
              enabled: true,
            },
          ],
          persona: { summary: personaSummary },
        }}
        onSelectModel={() => context.onOpenSettingsSection("models")}
        onSelectProject={() => context.onOpenSettingsSection("projects")}
        onBindProject={() => context.onOpenSettingsSection("projects")}
        onOpenPersonaHistory={() => setPersonaHistoryOpen(true)}
        automationsSlot={
          <BotAutomationsSection
            botId={contactId}
            botName={entry.displayName}
            rules={fixtures.rules}
            onToggleEnabled={fixtures.toggleRule}
            onReviewApproval={context.toggleInbox}
            onCreateAutomation={() => {
              fixtures.setCreateRuleFor(contactId);
              context.onOpenSettingsSection("automations");
            }}
            onDraftSetupPrompt={(_, text) => {
              context.setDraft(
                entry.displayName,
                [context.drafts[entry.displayName], text].filter(Boolean).join("\n"),
              );
              context.setSlot(null);
              container.current?.querySelector("textarea")?.focus();
            }}
          />
        }
      />
      <Dialog open={personaHistoryOpen} onOpenChange={setPersonaHistoryOpen}>
        <DialogPopup {...resolveExodusThemeAttributes(context.theme)}>
          <DialogHeader>
            <DialogTitle>{pick({ zh: "人格版本记录", en: "Persona history" }, locale)}</DialogTitle>
            <DialogDescription>
              {entry.displayName} · {pick({ zh: "当前版本", en: "Current revision" }, locale)}
            </DialogDescription>
            <p>{personaSummary}</p>
          </DialogHeader>
        </DialogPopup>
      </Dialog>
    </>
  );
}
