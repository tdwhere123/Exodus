import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { pick } from "../i18n/localizedCopy";
import { BotConfigModal } from "~/domains/relations/bot-config/BotConfigModal";
import {
  CreateBotModal,
  OptionPicker,
  RelationDialog,
} from "~/domains/relations/bot-config/CreateBotModal";
import { useGT } from "gt-react";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { CreateRoomModal } from "~/domains/relations/bot-config/CreateRoomModal";
import type { PersonaDocumentKind } from "~/domains/relations/bot-config/botConfigTypes";
import { type SpecimenContext } from "../specimenData";
import { BotAutomations } from "../SceneCompanionCard";

export function DirectoryDialogs({ context }: { context: SpecimenContext }) {
  const gt = useGT();
  const { directory: d, locale, models, fixtures } = context,
    modal = d.modal;
  if (!modal) return null;
  const controls = {
    open: true,
    onOpenChange: (open: boolean) => {
      if (!open) d.setModal(null);
    },
  };
  const options = models.catalog.map((m) => ({ id: m.slug, name: m.name }));
  if (modal.kind === "bot")
    return (
      <CreateBotModal
        {...controls}
        models={options}
        onCreate={(draft) => {
          if (draft.portrait.kind === "neighbor")
            context.selectConversation(
              d.createBot(draft, getNeighborAvatarById(draft.portrait.id)!.headshot.src),
            );
          else {
            const reader = new FileReader();
            reader.onload = () =>
              context.selectConversation(d.createBot(draft, String(reader.result)));
            reader.readAsDataURL(draft.portrait.file);
          }
        }}
      />
    );
  if (modal.kind === "room")
    return (
      <CreateRoomModal
        {...controls}
        bots={d.bots.filter((b) => b.lifecycle !== "archived")}
        projects={fixtures.projects}
        onCreate={(draft) => context.selectConversation(d.createRoom(draft))}
      />
    );
  if (modal.kind === "room-config") {
    const room = d.rooms.find((item) => item.id === modal.id);
    if (!room) return null;
    const members = room.members.map((m) => ({ value: m.id, label: m.displayName }));
    return (
      <RelationDialog {...controls} heading={gt("Configure {name}", { name: room.displayName })}>
        <div data-relation="relation-body">
          <label data-relation="relation-field">
            {gt("Coordinator")}
            <Select
              items={members}
              value={room.coordinatorId}
              onValueChange={(id) => {
                if (id) d.updateRoom(room.id, { coordinatorId: id });
              }}
            >
              <SelectTrigger size="sm" aria-label={gt("Coordinator")}>
                <SelectValue placeholder={gt("Select a member")} />
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {members.map((member) => (
                  <SelectItem key={member.value} value={member.value}>
                    {member.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </label>
          <OptionPicker
            label={gt("Discussion project")}
            value={room.projectId}
            options={fixtures.projects}
            emptyLabel={gt("No project mounted")}
            onChange={(id) => d.updateRoom(room.id, { projectId: id })}
          />
        </div>
      </RelationDialog>
    );
  }
  if (modal.kind !== "config") return null;
  const id = modal.id,
    profile = d.profiles[id]!;
  const patch = (data: Partial<typeof profile>) => d.patch(id, data);
  const document = (kind: PersonaDocumentKind) => {
    const versions = profile.documents[kind],
      latest = versions.at(-1)!;
    return {
      body: latest.body[locale],
      revision: latest.id,
      updatedLabel: "09:12",
      hasPrevious: versions.length > 1,
      history: versions
        .toReversed()
        .map((v) => ({ id: v.id, label: `v${v.id}`, content: v.body[locale] })),
    };
  };
  return (
    <BotConfigModal
      {...controls}
      initialSection={modal.section ?? "general"}
      bot={{
        id,
        displayName: profile.name,
        ...profile,
        modelReady: !!profile.modelId,
      }}
      models={options}
      efforts={(models.catalog.find((m) => m.slug === profile.modelId)?.effortLevels ?? []).map(
        (e) => ({ id: e.id, name: e.name[locale] }),
      )}
      projects={fixtures.projects.map((p) => ({
        ...p,
        pathHint: p.path,
        granted: !!profile.grants[p.id],
      }))}
      globalSkills={{
        state: "ready",
        skills: [
          {
            id: "reading",
            name: pick({ zh: "阅读批注", en: "Reading notes" }, locale),
            enabled: !!profile.skills.reading,
          },
        ],
      }}
      projectSkills={{
        state: "ready",
        skills: [
          {
            id: "review",
            name: pick({ zh: "变更审阅", en: "Change review" }, locale),
            enabled: !!profile.skills.review,
          },
        ],
      }}
      persona={{ self_agreement: document("self_agreement"), self_habits: document("self_habits") }}
      onNameChange={(name) => patch({ name })}
      onPickAvatar={(avatarId) =>
        patch({ avatarId, portraitSrc: getNeighborAvatarById(avatarId)!.headshot.src })
      }
      onUploadAvatar={(file) => {
        const reader = new FileReader();
        reader.onload = () => patch({ avatarId: null, portraitSrc: String(reader.result) });
        reader.readAsDataURL(file);
      }}
      onSelectModel={(modelId) => patch({ modelId })}
      onSelectEffort={(effortId) => patch({ effortId })}
      onToggleProjectGrant={(key, granted) =>
        patch({ grants: { ...profile.grants, [key]: granted } })
      }
      onToggleSkill={(key, enabled) => patch({ skills: { ...profile.skills, [key]: enabled } })}
      onRevertPersona={(kind, revision) => d.revise(id, kind, revision, false)}
      onResetPersona={(kind, revision) => d.revise(id, kind, revision, true)}
      onArchiveBot={() => patch({ archived: true })}
      onRestoreBot={() => patch({ archived: false })}
      onDeleteBot={() => d.deleteBot(id)}
      deletionImpact={pick(
        {
          zh: "将移除这位邻居及其聊天室成员身份。",
          en: "Removes this neighbor and their Room memberships.",
        },
        locale,
      )}
      automationsSlot={<BotAutomations context={context} id={id} />}
    />
  );
}
