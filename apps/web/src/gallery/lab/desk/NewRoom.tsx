import { useId, useState } from "react";
import type { CreateRoomModalProps } from "~/domains/relations/bot-config/botConfigTypes";
import {
  CreationActions,
  OptionPicker,
  RelationDialog,
} from "~/domains/relations/bot-config/CreateBotModal";
import { ContactPortrait } from "~/domains/relations/contacts/ContactsRail";
import { Check } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { target } from "../LabComposer";

export function NewRoom({
  locale,
  bots,
  projects,
  onCreate,
  onCancel,
}: Pick<CreateRoomModalProps, "bots" | "projects" | "onCreate"> & {
  locale: SpecimenLocale;
  onCancel: () => void;
}) {
  const nameId = useId();
  const [name, setName] = useState("");
  const [memberIds, setMembers] = useState<string[]>([]);
  const [lead, setLead] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const members = memberIds.flatMap((id) => bots.filter((b) => b.id === id));
  const defaultLead = members.find((m) => m.id === target.botId) ?? members[0];
  const coordinatorId = lead ?? defaultLead?.id;
  const heading = pick({ zh: "新建聊天室", en: "New room" }, locale);
  return (
    <RelationDialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      heading={heading}
    >
      <form
        data-new-room=""
        data-relation="relation-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && coordinatorId)
            onCreate({ name: name.trim(), memberIds, coordinatorId, projectId });
        }}
      >
        <div data-relation="relation-body">
          <div data-relation="relation-field">
            <label htmlFor={nameId}>{pick({ zh: "聊天室名称", en: "Room name" }, locale)}</label>
            <Input
              id={nameId}
              value={name}
              required
              onChange={(e) => setName(e.target.value)}
              placeholder={pick({ zh: "比如，周末读书会", en: "Weekend book club" }, locale)}
            />
          </div>
          <fieldset>
            <legend>{pick({ zh: "邀请邻伴", en: "Invite neighbors" }, locale)}</legend>
            <div data-room-invites="">
              {bots.map((bot) => {
                const chosen = memberIds.includes(bot.id);
                return (
                  <button
                    type="button"
                    key={bot.id}
                    aria-pressed={chosen}
                    onClick={() => {
                      if (chosen && lead === bot.id) setLead(null);
                      setMembers(
                        chosen ? memberIds.filter((id) => id !== bot.id) : [...memberIds, bot.id],
                      );
                    }}
                  >
                    <ContactPortrait contact={bot} size={46} />
                    <span>{bot.displayName}</span>
                    {chosen && <Check size={12} weight="bold" aria-hidden />}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div data-room-options="">
            <OptionPicker
              label={pick({ zh: "协调者", en: "Coordinator" }, locale)}
              disabled={!defaultLead}
              options={members.map((m) => ({ id: m.id, name: m.displayName }))}
              value={lead}
              emptyLabel={
                defaultLead
                  ? pick({ zh: "自动 · ", en: "Auto · " }, locale) + defaultLead.displayName
                  : pick({ zh: "先选择邻伴", en: "Choose a member" }, locale)
              }
              onChange={setLead}
            />
            <OptionPicker
              label={pick({ zh: "讨论项目", en: "Discussion project" }, locale)}
              options={projects}
              value={projectId}
              onChange={setProjectId}
              emptyLabel={pick({ zh: "不关联项目", en: "No project" }, locale)}
            />
          </div>
          <p>
            {pick(
              {
                zh: "不点名时，只有协调者会回复。用 @ 可以单独或同时邀请几位邻伴。",
                en: "Only the coordinator replies by default. Use @ to ask one or more people instead.",
              },
              locale,
            )}
          </p>
          {projectId && (
            <p>
              {pick(
                {
                  zh: "项目成果可以分享到这里。每位成员仍需单独获得项目访问权限。",
                  en: "Project results can be shared here. Members still need individual project access.",
                },
                locale,
              )}
            </p>
          )}
        </div>
        <CreationActions
          onCancel={onCancel}
          disabled={!name.trim() || !coordinatorId}
          label={pick({ zh: "创建聊天室", en: "Create room" }, locale)}
        />
      </form>
    </RelationDialog>
  );
}
