import { T, useGT } from "gt-react";
import { useId, useState, type ReactNode } from "react";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { UserCircle, WarningCircle } from "~/ui/icons";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  LifecycleSection,
  LoadingNote,
  PersonaSection,
  type BotModalSettingsProps,
} from "./BotConfigSections";
import { OptionPicker, PortraitPicker, RelationDialog } from "./CreateBotModal";
import type { BotConfigModalProps, SkillConfigOption, SkillsSnapshot } from "./botConfigTypes";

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

type Section = NonNullable<BotModalSettingsProps["initialSection"]>;

function BotSettings(props: BotModalSettingsProps) {
  const gt = useGT();
  const [section, setSection] = useState<Section>(props.initialSection ?? "general");
  const isReadOnlyAccess =
    props.bot.archived || props.bot.lifecycle === "deleting" || props.bot.lifecycle === "deleted";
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
            {isReadOnlyAccess && (
              <p data-relation="relation-note">
                <T>Restore this Bot to change project access.</T>
              </p>
            )}
            {props.projects.length ? (
              <InsetGroup>
                {props.projects.map((p) => (
                  <ToggleRow
                    key={p.id}
                    name={p.name}
                    description={p.pathHint}
                    checked={p.granted}
                    disabled={isReadOnlyAccess}
                    onChange={(granted) => props.onToggleProjectGrant(p.id, granted)}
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
            <p data-relation="relation-note">
              <T>
                Managed autonomously by this Bot through conversation. View history, revert, or
                reset here.
              </T>
            </p>
            {props.personaLoading && <LoadingNote label={<T>Loading persona…</T>} />}
            {props.personaError && (
              <Alert variant="error">
                <WarningCircle size={16} aria-hidden="true" />
                <AlertDescription>{props.personaError}</AlertDescription>
              </Alert>
            )}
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
        {section === "more" && <LifecycleSection {...props} />}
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
}: BotModalSettingsProps) {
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
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const next = e.target.value.trim();
              e.target.value = next || bot.displayName;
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
      <FormSection title={<T>Capabilities</T>}>
        <InsetGroup>
          <FormRow
            label={<T>History inspection</T>}
            description={
              <T>
                This Bot has read-only access to history from its own conversations, Forks, and
                active Rooms. Workers do not inherit this access.
              </T>
            }
            control={<T>Enabled by default</T>}
          />
        </InsetGroup>
      </FormSection>
    </FormSection>
  );
}

function ToggleRow({
  name,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  name: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <FormRow
      htmlFor={id}
      label={name}
      description={description}
      disabled={disabled}
      control={
        <Switch
          size="sm"
          id={id}
          aria-label={name}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      }
    />
  );
}

function skillRowDescription(
  s: SkillConfigOption,
  gt: ReturnType<typeof useGT>,
): string | undefined {
  const parts: string[] = [];
  if (s.shadowedByName)
    parts.push(gt("Overridden by project skill {name}", { name: s.shadowedByName }));
  if (s.providerEnabled === false) parts.push(gt("Disabled in Pi"));
  if (s.description) parts.push(s.description);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function SkillGroup({
  title,
  snapshot,
  onToggleSkill,
}: {
  title: ReactNode;
  snapshot: SkillsSnapshot;
  onToggleSkill: BotModalSettingsProps["onToggleSkill"];
}) {
  const gt = useGT();
  const skills = snapshot.state === "ready" || snapshot.state === "stale" ? snapshot.skills : [];
  return (
    <FormSection title={title}>
      {snapshot.state === "loading" && <LoadingNote label={<T>Loading skills…</T>} />}
      {snapshot.state === "unavailable" && (
        <p data-relation="relation-note">
          <T>Skills unavailable</T>
          {snapshot.reason && <> · {snapshot.reason}</>}
        </p>
      )}
      {snapshot.state === "stale" && (
        <div data-relation="skills-stale-note" role="status">
          <WarningCircle size={14} aria-hidden="true" />
          <span>{snapshot.note ?? <T>Skill catalog is stale and refreshing.</T>}</span>
        </div>
      )}
      {(snapshot.state === "empty" ||
        ((snapshot.state === "ready" || snapshot.state === "stale") && !skills.length)) && (
        <p data-relation="relation-note">
          <T>No skills found</T>
        </p>
      )}
      {(snapshot.state === "ready" || snapshot.state === "stale") && skills.length > 0 && (
        <InsetGroup>
          {skills.map((skill) => {
            const description = skillRowDescription(skill, gt);
            return (
              <ToggleRow
                key={skill.id}
                name={skill.name}
                {...(description === undefined ? {} : { description })}
                checked={skill.enabled}
                onChange={(enabled) => onToggleSkill(skill.id, enabled)}
              />
            );
          })}
        </InsetGroup>
      )}
    </FormSection>
  );
}
