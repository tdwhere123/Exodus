import { T, useGT } from "gt-react";
import { useId, useState } from "react";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Input } from "~/ui/primitives/input";
import { ContactPortrait } from "../contacts/ContactsRail";
import { CreationActions, OptionPicker, RelationDialog } from "./CreateBotModal";
import type { CreateRoomModalProps } from "./botConfigTypes";

export function CreateRoomModal({ open, onOpenChange, ...props }: CreateRoomModalProps) {
  return (
    <RelationDialog open={open} onOpenChange={onOpenChange} heading={<T>Create Room</T>}>
      {open && <RoomForm {...props} onCancel={() => onOpenChange(false)} />}
    </RelationDialog>
  );
}

function RoomForm({
  bots,
  projects,
  onCreate,
  onCancel,
}: Omit<CreateRoomModalProps, "open" | "onOpenChange"> & { onCancel: () => void }) {
  const gt = useGT();
  const nameId = useId();
  const [name, setName] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [coordinatorId, setCoordinatorId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const members = bots.filter((bot) => memberIds.includes(bot.id));
  const coordinator = members.find((bot) => bot.id === coordinatorId);
  const project = projects.find((option) => option.id === projectId);
  return (
    <form
      data-relation="relation-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && coordinator)
          onCreate({
            name: name.trim(),
            memberIds: members.map((member) => member.id),
            coordinatorId: coordinator.id,
            projectId: project?.id ?? null,
          });
      }}
    >
      <div data-relation="relation-body">
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Room name</T>
          </label>
          <Input
            id={nameId}
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <fieldset data-relation="room-members">
          <legend>
            <T>Members</T>
          </legend>
          {bots.map((bot) => (
            <label key={bot.id}>
              <Checkbox
                aria-label={bot.displayName}
                checked={memberIds.includes(bot.id)}
                onCheckedChange={(checked) => {
                  if (checked) setMemberIds([...memberIds, bot.id]);
                  else {
                    setMemberIds(memberIds.filter((id) => id !== bot.id));
                    if (coordinatorId === bot.id) setCoordinatorId(null);
                  }
                }}
              />
              <ContactPortrait contact={bot} />
              {bot.displayName}
            </label>
          ))}
          {!bots.length && (
            <p data-relation="relation-note">
              <T>No Bots available</T>
            </p>
          )}
        </fieldset>
        <OptionPicker
          label={gt("Coordinator")}
          options={members.map((bot) => ({ id: bot.id, name: bot.displayName }))}
          value={coordinator?.id ?? null}
          onChange={setCoordinatorId}
          emptyLabel={gt("Select a member")}
        />
        <OptionPicker
          label={gt("Discussion project")}
          options={projects}
          value={project?.id ?? null}
          onChange={setProjectId}
          emptyLabel={gt("No project mounted")}
        />
      </div>
      <CreationActions
        label={<T>Create Room</T>}
        disabled={!name.trim() || !coordinator}
        onCancel={onCancel}
      />
    </form>
  );
}
