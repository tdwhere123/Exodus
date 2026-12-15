import { T, useGT } from "gt-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useId, useState, type ReactNode } from "react";
import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { WarningCircle } from "~/ui/icons";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { CRISP_TRANSITION, INSTANT_TRANSITION } from "~/ui/motion/motionTokens";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  LifecycleSection,
  LoadingNote,
  PersonaSection,
  type BotModalSettingsProps,
} from "./BotConfigSections";
import { BotVoiceSettings } from "./voice/BotVoiceSettings";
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
      <BotSettings key={props.bot.id} {...props} />
    </RelationDialog>
  );
}

type Section = NonNullable<BotModalSettingsProps["initialSection"]>;

function BotSettings(props: BotModalSettingsProps) {
  const gt = useGT();
  const reducedMotion = useReducedMotion() === true;
  const [section, setSection] = useState<Section>(props.initialSection ?? "general");
  const isReadOnly =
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
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          data-relation="relation-body"
          key={section}
          initial={reducedMotion ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
          transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
        >
          {section === "general" && (
            <>
              <General {...props} readOnly={isReadOnly} />
              {props.voiceSettings ? (
                <BotVoiceSettings
                  key={JSON.stringify(props.voiceSettings.profile)}
                  {...props.voiceSettings}
                  disabled={isReadOnly || props.voiceSettings.disabled}
                />
              ) : null}
            </>
          )}
          {section === "access" && (
            <FormSection title={<T>Project access</T>}>
              {isReadOnly && (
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
                      disabled={isReadOnly}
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
              {props.skillCatalogRefresh}
              {isReadOnly && (
                <p data-relation="relation-note">
                  <T>Restore this Bot to change skill settings.</T>
                </p>
              )}
              <p data-relation="relation-note">
                <T>Skills filter capabilities without adding permissions.</T>
              </p>
              <SkillGroup
                title={<T>Pi Global Skills</T>}
                snapshot={props.globalSkills}
                disabled={isReadOnly}
                onToggleSkill={props.onToggleSkill}
              />
              <SkillGroup
                title={<T>Current Project Skills</T>}
                snapshot={props.projectSkills}
                disabled={isReadOnly}
                onToggleSkill={props.onToggleSkill}
              />
            </>
          )}
          {section === "persona" && (
            <>
              {isReadOnly && (
                <p data-relation="relation-note">
                  <T>Restore this Bot to revert or reset persona documents.</T>
                </p>
              )}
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
                  readOnly={isReadOnly}
                  onResetPersona={props.onResetPersona}
                  onRevertPersona={props.onRevertPersona}
                />
              ))}
            </>
          )}
          {section === "more" && <LifecycleSection {...props} />}
        </motion.div>
      </AnimatePresence>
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
  readOnly,
  onNameChange,
  onPickAvatar,
  onUploadAvatar,
  onSelectModel,
  onSelectEffort,
}: BotModalSettingsProps & { readonly readOnly: boolean }) {
  const gt = useGT();
  const nameId = useId();
  const catalogPortrait = resolveNeighborPortrait(bot.avatarId);
  const portrait = bot.portraitSrc ?? catalogPortrait.src;
  const opticalCenter =
    bot.opticalCenter ?? (!bot.portraitSrc ? catalogPortrait.opticalCenter : null);
  return (
    <FormSection
      title={<T>General</T>}
      action={
        <span data-relation="relation-readiness">
          {bot.modelReady ? <T>Ready</T> : <T>Model not ready</T>}
        </span>
      }
    >
      {readOnly && (
        <p data-relation="relation-note">
          <T>This Bot is read-only while archived or deleting. Restore it in More to edit.</T>
        </p>
      )}
      <div data-relation="config-identity">
        <PortraitStage
          src={portrait}
          alt={bot.displayName}
          variant="headshot"
          size={48}
          shape="soft-round"
          fallbackLabel={bot.displayName}
          {...(opticalCenter ? { opticalCenter } : {})}
        />
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Display name</T>
          </label>
          <Input
            key={bot.displayName}
            id={nameId}
            defaultValue={bot.displayName}
            disabled={readOnly}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
            }}
            onBlur={(e) => {
              if (readOnly) return;
              const next = e.target.value.trim();
              e.target.value = next || bot.displayName;
              if (next && next !== bot.displayName) onNameChange(next);
            }}
          />
        </div>
      </div>
      <PortraitPicker
        selected={bot.avatarId}
        disabled={readOnly}
        onPick={onPickAvatar}
        onUpload={onUploadAvatar}
      />
      <div data-relation="config-model">
        <OptionPicker
          label={gt("Default model")}
          options={models}
          value={bot.modelId}
          disabled={readOnly}
          onChange={onSelectModel}
          emptyLabel={gt("No default model")}
        />
        {efforts.length > 0 || bot.effortId !== null ? (
          <OptionPicker
            label={gt("Reasoning effort")}
            options={efforts}
            value={bot.effortId}
            disabled={readOnly}
            onChange={onSelectEffort}
            emptyLabel={gt("Model default")}
          />
        ) : null}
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
  if (s.managed) parts.push(gt("Installed on this host"));
  if (s.shadowedByNative) parts.push(gt("Overridden by a Pi skill"));
  else if (s.shadowedByName)
    parts.push(gt("Overridden by project skill {name}", { name: s.shadowedByName }));
  if (s.providerEnabled === false)
    parts.push(s.managed ? gt("Unavailable on this host") : gt("Disabled in Pi"));
  if (s.description) parts.push(s.description);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function SkillGroup({
  title,
  snapshot,
  disabled = false,
  onToggleSkill,
}: {
  title: ReactNode;
  snapshot: SkillsSnapshot;
  disabled?: boolean;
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
                disabled={disabled || (skill.managed === true && skill.providerEnabled === false)}
                onChange={(enabled) => onToggleSkill(skill.id, enabled)}
              />
            );
          })}
        </InsetGroup>
      )}
    </FormSection>
  );
}
