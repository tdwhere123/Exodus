import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { pick } from "../i18n/localizedCopy";
import { BotConfigModal } from "~/domains/relations/bot-config/BotConfigModal";
import {
  CreateBotModal,
  OptionPicker,
  RelationDialog,
} from "~/domains/relations/bot-config/CreateBotModal";
import { T, useGT } from "gt-react";
import { ContactPortrait } from "~/domains/relations/contacts/ContactsRail";
import { Checkbox } from "~/ui/primitives/checkbox";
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
    const activeBots = d.bots.filter((bot) => bot.lifecycle !== "archived");
    const memberIds = new Set(room.members.map((m) => m.id));
    const members = room.members.map((m) => ({ value: m.id, label: m.displayName }));
    return (
      <RelationDialog {...controls} heading={gt("Configure {name}", { name: room.displayName })}>
        <div data-relation="relation-body">
          <fieldset data-relation="room-members">
            <legend>
              <T>Members</T>
            </legend>
            {activeBots.map((bot) => {
              const checked = memberIds.has(bot.id);
              const isOnlyMember = checked && room.members.length <= 1;
              return (
                <label key={bot.id}>
                  <Checkbox
                    aria-label={bot.displayName}
                    checked={checked}
                    disabled={isOnlyMember}
                    onCheckedChange={(nextChecked) => {
                      if (nextChecked) d.addRoomMember(room.id, bot.id);
                      else d.removeRoomMember(room.id, bot.id);
                    }}
                  />
                  <ContactPortrait contact={bot} size={28} />
                  {bot.displayName}
                </label>
              );
            })}
          </fieldset>
          <label data-relation="relation-field">
            {gt("Coordinator")}
            <Select
              items={members}
              value={room.coordinatorId ?? ""}
              onValueChange={(id) => {
                d.setRoomCoordinator(room.id, id || null);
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
        avatarId: profile.avatarId,
        portraitSrc: profile.portraitSrc,
        ...(profile.opticalCenter ? { opticalCenter: profile.opticalCenter } : {}),
        modelId: profile.modelId,
        effortId: profile.effortId,
        archived: profile.archived,
        modelReady: !!profile.modelId,
      }}
      models={options}
      efforts={(models.catalog.find((m) => m.slug === profile.modelId)?.effortLevels ?? []).map(
        (e) => ({ id: e.id, name: e.name[locale] }),
      )}
      projects={fixtures.projects.map((p) => ({
        ...p,
        pathHint: p.path,
        access: profile.grants[p.id] ? ("read" as const) : null,
      }))}
      globalSkills={{
        state: "ready",
        skills: fixtures.installedSkills
          .filter((skill) => skill.id !== "review")
          .map((skill) => ({
            id: skill.id,
            name: pick(skill.name, locale),
            enabled: !!profile.skills[skill.id],
          })),
      }}
      projectSkills={{
        state: "ready",
        skills: fixtures.installedSkills
          .filter((skill) => skill.id === "review")
          .map((skill) => ({
            id: skill.id,
            name: pick(skill.name, locale),
            enabled: !!profile.skills[skill.id],
          })),
      }}
      persona={{ self_agreement: document("self_agreement"), self_habits: document("self_habits") }}
      onNameChange={(name) => patch({ name })}
      onPickAvatar={(avatarId) => {
        const avatar = getNeighborAvatarById(avatarId)!;
        patch({
          avatarId,
          portraitSrc: avatar.headshot.src,
          opticalCenter: avatar.headshot.opticalCenter,
        });
      }}
      onUploadAvatar={(file) => {
        const reader = new FileReader();
        reader.onload = () =>
          patch({ avatarId: null, portraitSrc: String(reader.result), opticalCenter: null });
        reader.readAsDataURL(file);
      }}
      onSelectModel={(modelId) => {
        if (profile.modelId !== modelId) patch({ modelId, effortId: null });
      }}
      onSelectEffort={(effortId) => patch({ effortId })}
      onToggleProjectGrant={(key, access) =>
        patch({ grants: { ...profile.grants, [key]: access !== null } })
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
