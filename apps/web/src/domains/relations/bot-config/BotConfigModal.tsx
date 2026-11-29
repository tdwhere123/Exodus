import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { CaretRight, UserCircle } from "~/ui/icons";
import { OptionPicker, PortraitPicker, RelationDialog } from "./CreateBotModal";
import type {
  BotConfigModalProps,
  PersonaDocument,
  PersonaDocumentKind,
  SkillsSnapshot,
} from "./botConfigTypes";

export function BotConfigModal({ open, onOpenChange, ...props }: BotConfigModalProps) {
  const gt = useGT();
  return (
    <RelationDialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      heading={gt("Configure {name}", { name: props.bot.displayName })}
    >
      {open && <BotSettings key={props.bot.id} {...props} />}
    </RelationDialog>
  );
}

type SettingsProps = Omit<BotConfigModalProps, "open" | "onOpenChange">;
type Section = NonNullable<SettingsProps["initialSection"]>;

function BotSettings(props: SettingsProps) {
  const gt = useGT();
  const [section, setSection] = useState<Section>(props.initialSection ?? "general");
  const sections: Record<Section, string> = {
    general: gt("General"),
    access: gt("Project access"),
    skills: gt("Skills"),
    persona: gt("Persona"),
    more: gt("More"),
  };
  return (
    <>
      <nav data-relation="relation-nav" aria-label={gt("Bot settings")}>
        {(Object.keys(sections) as Section[]).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={section === id}
            onClick={() => setSection(id)}
          >
            {sections[id]}
          </button>
        ))}
      </nav>
      <div data-relation="relation-body" key={section}>
        {section === "general" && <General {...props} />}
        {section === "access" && (
          <FormSection title={<T>Project access</T>}>
            {props.projects.length ? (
              <InsetGroup>
                {props.projects.map((project) => (
                  <ToggleRow
                    key={project.id}
                    name={project.name}
                    description={project.pathHint}
                    checked={project.granted}
                    onChange={(granted) => props.onToggleProjectGrant(project.id, granted)}
                  />
                ))}
              </InsetGroup>
            ) : (
              <p data-relation="relation-note">
                <T>No registered projects</T>
              </p>
            )}
          </FormSection>
        )}
        {section === "skills" && (
          <>
            <p data-relation="relation-note">
              <T>Skills filter capabilities without adding permissions.</T>
            </p>
            <SkillGroup
              title={<T>Pi Global Skills</T>}
              snapshot={props.globalSkills}
              onToggleSkill={props.onToggleSkill}
            />
            <SkillGroup
              title={<T>Current Project Skills</T>}
              snapshot={props.projectSkills}
              onToggleSkill={props.onToggleSkill}
            />
          </>
        )}
        {section === "persona" && (
          <>
            {(["self_agreement", "self_habits"] as const).map((kind) => (
              <PersonaSection
                key={kind + props.persona[kind].revision}
                kind={kind}
                document={props.persona[kind]}
                onResetPersona={props.onResetPersona}
                onRevertPersona={props.onRevertPersona}
              />
            ))}
          </>
        )}
        {section === "more" && <Lifecycle {...props} />}
      </div>
      <AutosaveStatus
        status={props.saveStatus ?? "idle"}
        {...(props.saveError && { errorMessage: props.saveError })}
      />
    </>
  );
}

function General({
  bot,
  models,
  efforts,
  onNameChange,
  onPickAvatar,
  onUploadAvatar,
  onSelectModel,
  onSelectEffort,
}: SettingsProps) {
  const gt = useGT();
  const nameId = useId();
  const portrait =
    bot.portraitSrc ?? (bot.avatarId && getNeighborAvatarById(bot.avatarId)?.headshot.src);
  return (
    <FormSection
      title={<T>General</T>}
      action={
        <span data-relation="relation-readiness">
          {bot.modelReady ? <T>Ready</T> : <T>Model not ready</T>}
        </span>
      }
    >
      <div data-relation="config-identity">
        <span data-ex-avatar-stage="" data-relation="config-portrait">
          {portrait ? <img src={portrait} alt={bot.displayName} /> : <UserCircle />}
        </span>
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Display name</T>
          </label>
          <Input
            key={bot.displayName}
            id={nameId}
            defaultValue={bot.displayName}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const next = event.target.value.trim();
              event.target.value = next || bot.displayName;
              if (next && next !== bot.displayName) onNameChange(next);
            }}
          />
        </div>
      </div>
      <PortraitPicker selected={bot.avatarId} onPick={onPickAvatar} onUpload={onUploadAvatar} />
      <div data-relation="config-model">
        <OptionPicker
          label={gt("Default model")}
          options={models}
          value={bot.modelId}
          onChange={onSelectModel}
          emptyLabel={gt("No default model")}
        />
        <OptionPicker
          label={gt("Reasoning effort")}
          options={efforts}
          value={bot.effortId}
          onChange={onSelectEffort}
          emptyLabel={gt("Model default")}
        />
      </div>
    </FormSection>
  );
}

function ToggleRow({
  name,
  description,
  checked,
  onChange,
}: {
  name: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <FormRow
      htmlFor={id}
      label={name}
      description={description}
      control={
        <Switch size="sm" id={id} aria-label={name} checked={checked} onCheckedChange={onChange} />
      }
    />
  );
}

function SkillGroup({
  title,
  snapshot,
  onToggleSkill,
}: {
  title: ReactNode;
  snapshot: SkillsSnapshot;
  onToggleSkill: SettingsProps["onToggleSkill"];
}) {
  return (
    <FormSection title={title}>
      {snapshot.state === "unavailable" ? (
        <p data-relation="relation-note">
          <T>Skills unavailable</T>
          {snapshot.reason && <> · {snapshot.reason}</>}
        </p>
      ) : snapshot.state === "empty" || !snapshot.skills.length ? (
        <p data-relation="relation-note">
          <T>No skills found</T>
        </p>
      ) : (
        <InsetGroup>
          {snapshot.skills.map((skill) => (
            <ToggleRow
              key={skill.id}
              name={skill.name}
              checked={skill.enabled}
              onChange={(enabled) => onToggleSkill(skill.id, enabled)}
            />
          ))}
        </InsetGroup>
      )}
    </FormSection>
  );
}

function PersonaSection({
  kind,
  document,
  onResetPersona,
  onRevertPersona,
}: {
  kind: PersonaDocumentKind;
  document: PersonaDocument;
} & Pick<SettingsProps, "onResetPersona" | "onRevertPersona">) {
  const [confirm, setConfirm] = useState(false);
  const gt = useGT();
  return (
    <FormSection
      title={kind === "self_agreement" ? <T>Long-Term Agreement</T> : <T>Behavioral Habits</T>}
      description={gt("Revision {revision} · {updated}", {
        revision: document.revision,
        updated: document.updatedLabel,
      })}
    >
      <div data-relation="persona-body">{document.body || <T>Empty</T>}</div>
      <Collapsible data-relation="persona-history">
        <CollapsibleTrigger>
          <CaretRight size={13} aria-hidden="true" />
          <T>Revision history</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div data-relation="persona-revisions">
            {document.history.length ? (
              document.history.map((revision) => (
                <Collapsible key={revision.id}>
                  <CollapsibleTrigger>
                    <CaretRight size={13} aria-hidden="true" />
                    {revision.label}
                  </CollapsibleTrigger>
                  <CollapsiblePanel>
                    <div data-relation="persona-body">{revision.content || <T>Empty</T>}</div>
                  </CollapsiblePanel>
                </Collapsible>
              ))
            ) : (
              <p data-relation="relation-note">
                <T>No earlier revisions</T>
              </p>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
      <div data-relation="persona-actions">
        <Button
          variant="outline"
          size="compact"
          disabled={!document.hasPrevious}
          onClick={() => onRevertPersona(kind, document.revision)}
        >
          <T>Revert to previous</T>
        </Button>
        {confirm ? (
          <>
            <span>
              <T>Reset this document?</T>
            </span>
            <Button
              variant="outline"
              size="compact"
              onClick={() => {
                setConfirm(false);
                onResetPersona(kind, document.revision);
              }}
            >
              <T>Confirm reset</T>
            </Button>
            <Button size="compact" variant="ghost" onClick={() => setConfirm(false)}>
              <T>Cancel</T>
            </Button>
          </>
        ) : (
          <Button
            size="compact"
            variant="ghost"
            disabled={!document.body}
            onClick={() => setConfirm(true)}
          >
            <T>Reset to empty</T>
          </Button>
        )}
      </div>
    </FormSection>
  );
}

function Lifecycle({
  bot,
  automationsSlot,
  deletionImpact,
  onArchiveBot,
  onRestoreBot,
  onDeleteBot,
}: SettingsProps) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {automationsSlot && <FormSection title={<T>Automations</T>}>{automationsSlot}</FormSection>}
      <FormSection title={<T>Lifecycle</T>}>
        <FormRow
          label={bot.archived ? <T>Archived</T> : <T>Active</T>}
          control={
            <Button
              variant="outline"
              size="compact"
              onClick={bot.archived ? onRestoreBot : onArchiveBot}
            >
              {bot.archived ? <T>Restore</T> : <T>Archive Bot</T>}
            </Button>
          }
        />
      </FormSection>
      <FormSection title={<T>Danger zone</T>} description={deletionImpact}>
        <div data-relation="persona-actions">
          {confirm ? (
            <>
              <Button
                variant="outline"
                size="compact"
                onClick={() => {
                  setConfirm(false);
                  onDeleteBot();
                }}
              >
                <T>Confirm permanent deletion</T>
              </Button>
              <Button variant="ghost" size="compact" onClick={() => setConfirm(false)}>
                <T>Cancel</T>
              </Button>
            </>
          ) : (
            <Button variant="outline" size="compact" onClick={() => setConfirm(true)}>
              <T>Delete permanently</T>
            </Button>
          )}
        </div>
      </FormSection>
    </>
  );
}
