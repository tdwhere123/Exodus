import { neighborSelectionProps } from "~/assets/avatars/neighborTone";
import { ProjectAccessSelect } from "./ProjectAccessSelect";
import { T, useGT } from "gt-react";
import { AnimatePresence, motion } from "motion/react";
import { useId, useRef, useState, type ReactNode } from "react";
import { formatBotLook, normalizeBotLook, parseBotLook, type BotLook } from "@exodus/contracts/bot";
import { BotLookPicker } from "../avatar/BotLookPicker";
import { isLookTaken, retargetBotLook } from "../avatar/botLookDraft";
import { NeighborAvatar, resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { WarningCircle } from "~/ui/icons";
import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Input } from "~/ui/primitives/input";
import { Button } from "~/ui/primitives/button";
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

export function BotConfigModal({
  open,
  onOpenChange,
  onOpenChangeComplete,
  ...props
}: BotConfigModalProps) {
  const gt = useGT();
  return (
    <RelationDialog
      open={open}
      onOpenChangeComplete={onOpenChangeComplete}
      onOpenChange={onOpenChange}
      wide
      heading={gt("Bot settings")}
    >
      <BotSettings key={JSON.stringify([props.bot.id, props.initialSection])} {...props} />
    </RelationDialog>
  );
}

type Section = NonNullable<BotModalSettingsProps["initialSection"]>;

function BotSettings(props: BotModalSettingsProps) {
  const gt = useGT();
  const reducedMotion = useExodusReducedMotion();
  const [section, setSection] = useState<Section>(props.initialSection ?? "general");
  const accessTab = useRef<HTMLButtonElement>(null);
  const isReadOnly =
    props.bot.archived || props.bot.lifecycle === "deleting" || props.bot.lifecycle === "deleted";
  const sections: Record<Section, string> = {
    general: gt("General"),
    access: gt("Files & access"),
    skills: gt("Skills"),
    persona: gt("Long-Term Agreements"),
    more: gt("More"),
  };
  return (
    <div data-relation="bot-settings">
      {props.mainBotVacant && !isReadOnly && (
        <Alert>
          <AlertDescription>
            <T>No main Bot is assigned. Restoring a Bot does not assign it automatically.</T>
          </AlertDescription>
          {props.onSetMainBot && (
            <Button variant="secondary" size="compact" onClick={props.onSetMainBot}>
              <T>Set as main</T>
            </Button>
          )}
        </Alert>
      )}
      <nav data-relation="relation-nav" aria-label={gt("Bot settings")}>
        {(Object.entries(sections) as [Section, string][]).map(([id, label]) => (
          <button
            type="button"
            key={id}
            ref={id === "access" ? accessTab : undefined}
            aria-pressed={section === id}
            onClick={() => {
              if (id === "persona") props.onOpenAgreements?.();
              setSection(id);
            }}
          >
            {label}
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
              <BotModel {...props} readOnly={isReadOnly} />
              {props.voiceSettings && (
                <BotVoiceSettings
                  key={JSON.stringify(props.voiceSettings.profile)}
                  {...props.voiceSettings}
                  disabled={isReadOnly || props.voiceSettings.disabled}
                />
              )}
              <div data-relation="bot-access-summary">
                <InsetGroup>
                  <FormRow
                    label={<T>Project access</T>}
                    interactive
                    onClick={() => {
                      accessTab.current?.focus();
                      setSection("access");
                    }}
                    control={
                      <span data-relation="bot-grants">
                        {props.projects.length ? (
                          <>
                            {props.projects.filter((p) => p.access !== null).length} /{" "}
                            {props.projects.length}
                          </>
                        ) : (
                          <T>No registered projects</T>
                        )}{" "}
                        <span aria-hidden="true">›</span>
                      </span>
                    }
                  />
                </InsetGroup>
              </div>
            </>
          )}
          {section === "access" && (
            <>
              {props.personalReadFoldersSlot}
              <FormSection title={<T>Project access</T>}>
                {isReadOnly && (
                  <p data-relation="relation-note">
                    <T>Restore this Bot to change project access.</T>
                  </p>
                )}
                {props.projects.length ? (
                  <InsetGroup>
                    {props.projects.map((p) => (
                      <FormRow
                        key={p.id}
                        label={p.name}
                        description={p.pathHint}
                        control={
                          <ProjectAccessSelect
                            label={p.name}
                            value={p.access}
                            disabled={isReadOnly}
                            onChange={(access) => props.onToggleProjectGrant(p.id, access)}
                            onRemove={() => props.onToggleProjectGrant(p.id, null)}
                          />
                        }
                      />
                    ))}
                  </InsetGroup>
                ) : (
                  <p data-relation="relation-note">
                    <T>No registered projects</T>
                  </p>
                )}
              </FormSection>
            </>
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
              {props.personaLoading && <LoadingNote label={<T>Loading…</T>} />}
              {props.personaError && (
                <Alert variant="error">
                  <WarningCircle size={16} aria-hidden="true" />
                  <AlertDescription>{props.personaError}</AlertDescription>
                </Alert>
              )}
              {!props.personaLoading && !props.personaError && (
                <PersonaSection
                  key={props.persona.self_agreement.revision}
                  kind="self_agreement"
                  onOpenHistory={props.onOpenAgreementHistory}
                  document={props.persona.self_agreement}
                  readOnly={isReadOnly}
                  onResetPersona={props.onResetPersona}
                  onRevertPersona={props.onRevertPersona}
                />
              )}
            </>
          )}
          {section === "more" && (
            <>
              <InsetGroup>
                {" "}
                <FormRow
                  label={<T>History inspection</T>}
                  description={
                    <T>
                      This Bot has read-only access to history from its own conversations, Forks,
                      and active Rooms. Workers do not inherit this access.
                    </T>
                  }
                  control={<T>Enabled by default</T>}
                />
              </InsetGroup>
              <LifecycleSection {...props} />
            </>
          )}
        </motion.div>
      </AnimatePresence>
      <AutosaveStatus
        status={props.saveStatus ?? "idle"}
        {...(props.saveError && { errorMessage: props.saveError })}
      />
    </div>
  );
}

function BotModel({
  bot,
  models,
  efforts,
  readOnly,
  onSelectModel,
  onSelectEffort,
}: BotModalSettingsProps & { readonly readOnly: boolean }) {
  const gt = useGT();
  return (
    <div data-relation="bot-model-group">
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
      {!bot.modelReady && (
        <span data-relation="relation-readiness">
          <T>Model not ready</T>
        </span>
      )}
    </div>
  );
}

function General({
  bot,
  readOnly,
  onNameChange,
  occupiedLooks,
  onPickAvatar,
  onUploadAvatar,
}: BotModalSettingsProps & { readonly readOnly: boolean }) {
  const gt = useGT();
  const nameId = useId();
  const [choosing, setChoosing] = useState(false);
  const currentLook = parseBotLook(bot.avatar) ?? parseBotLook(bot.avatarId);
  const initialLook = currentLook && normalizeBotLook(currentLook);
  const [draft, setDraft] = useState<BotLook | null>(null);
  const taken = draft !== null && isLookTaken(draft, occupiedLooks);
  const catalogPortrait = resolveNeighborPortrait(bot.avatar ?? bot.avatarId);
  const portrait = bot.portraitSrc ?? catalogPortrait.src;
  const opticalCenter =
    bot.opticalCenter ?? (!bot.portraitSrc ? catalogPortrait.opticalCenter : null);
  return (
    <div data-relation="bot-profile">
      {readOnly && (
        <p data-relation="relation-note">
          <T>This Bot is read-only while archived or deleting. Restore it in More to edit.</T>
        </p>
      )}
      <div data-relation="config-identity">
        <button
          data-relation="change-avatar"
          type="button"
          disabled={readOnly}
          aria-expanded={choosing}
          onClick={() => {
            setDraft(initialLook);
            setChoosing(!choosing);
          }}
        >
          {currentLook ? (
            <NeighborAvatar
              surface="picker"
              avatar={formatBotLook(currentLook)}
              name={bot.displayName}
              size={44}
              shape="soft-round"
            />
          ) : (
            <PortraitStage
              src={portrait}
              alt=""
              variant="headshot"
              size={44}
              shape="soft-round"
              fallbackLabel={bot.displayName}
              {...(opticalCenter ? { opticalCenter } : {})}
            />
          )}
          <span>{gt("Change avatar")}</span>
        </button>
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Display name</T>
          </label>
          <Input
            size="sm"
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
      {choosing && !readOnly && (
        <div data-relation="edit-look" {...neighborSelectionProps(draft)}>
          <PortraitPicker
            selected={draft}
            onPick={(id) => setDraft(draft ? retargetBotLook(draft, id) : parseBotLook(id))}
            onUpload={
              onUploadAvatar &&
              ((file) => {
                setChoosing(false);
                onUploadAvatar(file);
              })
            }
          />
          {draft && (
            <BotLookPicker
              look={draft}
              name={bot.displayName}
              taken={taken}
              disabled={false}
              onChange={(next) => setDraft(normalizeBotLook(next))}
            />
          )}
          {currentLook &&
            initialLook &&
            formatBotLook(currentLook) !== formatBotLook(initialLook) && (
              <p data-relation="relation-note">
                <T>Your saved look stays unchanged until you apply a new one.</T>
              </p>
            )}
          <div data-relation="edit-look-actions">
            <Button
              type="button"
              variant="ghost-muted"
              size="compact"
              onClick={() => setChoosing(false)}
            >
              {gt("Cancel")}
            </Button>
            <Button
              type="button"
              size="compact"
              disabled={
                !draft ||
                taken ||
                (currentLook !== null && formatBotLook(currentLook) === formatBotLook(draft))
              }
              onClick={() => {
                if (!draft || taken) return;
                onPickAvatar(formatBotLook(draft));
                setChoosing(false);
              }}
            >
              {gt("Apply look")}
            </Button>
          </div>
        </div>
      )}
    </div>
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
