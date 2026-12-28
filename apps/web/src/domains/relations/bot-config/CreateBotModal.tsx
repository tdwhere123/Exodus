import { T, useGT } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { BotLookPicker } from "../avatar/BotLookPicker";
import {
  draftFromLook,
  initialPortrait,
  isLookTaken,
  lookFromDraft,
  occupiedBotLooks,
} from "../avatar/botLookDraft";
import { Check, UploadSimple, WarningCircle } from "~/ui/icons";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Spinner } from "~/ui/layout/spinner";
import { PortraitStage } from "~/ui/motion/PortraitStage";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import type {
  ConfigOption,
  CreateBotModalProps,
  DraftPortrait,
  ModalControls,
} from "./botConfigTypes";
import "./bot-config.css";

export function RelationDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  heading,
  wide = false,
  children,
}: ModalControls & { heading: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
      <DialogPopup
        bottomStickOnMobile={false}
        data-relation="relation-dialog"
        data-ex-glass={wide ? undefined : "dropdown"}
        data-wide={wide}
      >
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        {children}
      </DialogPopup>
    </Dialog>
  );
}

export function PortraitPicker({
  selected,
  disabled = false,
  onPick,
  onUpload,
}: {
  selected: NeighborAvatarId | null;
  disabled?: boolean;
  onPick: (id: NeighborAvatarId) => void;
  onUpload?: ((file: File) => void) | undefined;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const gt = useGT();
  return (
    <fieldset data-relation="portrait-picker" disabled={disabled}>
      <legend>
        <T>Portrait</T>
      </legend>
      <div data-relation="portrait-options">
        {NEIGHBOR_AVATARS.map((avatar) => (
          <button
            type="button"
            data-ex-avatar-stage=""
            key={avatar.id}
            disabled={disabled}
            aria-label={gt("{name} portrait", { name: avatar.displayName })}
            aria-pressed={selected === avatar.id}
            onClick={() => onPick(avatar.id)}
          >
            <PortraitStage
              surface="picker"
              src={avatar.headshot.src}
              size={44}
              shape="soft-round"
              opticalCenter={avatar.headshot.opticalCenter}
              fallbackLabel={avatar.displayName}
            />
            {selected === avatar.id && (
              <span data-relation="portrait-selected" aria-hidden="true">
                <Check size={9} weight="bold" />
              </span>
            )}
          </button>
        ))}
      </div>
      {onUpload && (
        <>
          <input
            hidden
            type="file"
            ref={fileInput}
            accept="image/*"
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) onUpload(file);
              event.currentTarget.value = "";
            }}
          />
          <Button
            type="button"
            variant="secondary"
            size="compact"
            disabled={disabled}
            onClick={() => fileInput.current?.click()}
          >
            <UploadSimple size={14} weight="regular" aria-hidden="true" />
            <T>Upload portrait</T>
          </Button>
        </>
      )}
    </fieldset>
  );
}

export function OptionPicker({
  label,
  options,
  value,
  disabled = false,
  onChange,
  emptyLabel,
}: {
  label: string;
  options: readonly ConfigOption[];
  value: string | null;
  disabled?: boolean;
  onChange: (id: string | null) => void;
  emptyLabel: string;
}) {
  const id = useId();
  const items = [
    { value: null, label: emptyLabel, disabled: false },
    ...(value !== null && !options.some((option) => option.id === value)
      ? [{ value, label: value, disabled: true }]
      : []),
    ...options.map((option) => ({ value: option.id, label: option.name, disabled: false })),
  ];
  return (
    <div data-relation="relation-field">
      <label htmlFor={id}>{label}</label>
      <Select<string | null>
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={onChange}
      >
        <SelectTrigger id={id} size="sm" disabled={disabled}>
          <SelectValue placeholder={emptyLabel} />
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {items.map((item) => (
            <SelectItem key={item.value ?? ""} value={item.value} disabled={item.disabled}>
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function CreationActions({
  onCancel,
  disabled,
  submitting = false,
  label,
}: {
  onCancel: () => void;
  disabled: boolean;
  submitting?: boolean;
  label: ReactNode;
}) {
  return (
    <footer data-relation="relation-actions">
      <Button type="button" variant="ghost" disabled={submitting} onClick={onCancel}>
        <T>Cancel</T>
      </Button>
      <Button type="submit" disabled={disabled || submitting}>
        {submitting ? <Spinner size="xs" /> : null}
        {label}
      </Button>
    </footer>
  );
}

export function CreateBotModal({ open, onOpenChange, ...props }: CreateBotModalProps) {
  const [generation, setGeneration] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setGeneration((g) => g + 1);
  }
  return (
    <RelationDialog open={open} onOpenChange={onOpenChange} heading={<T>Create Bot</T>}>
      <CreateBotForm key={generation} {...props} onCancel={() => onOpenChange(false)} />
    </RelationDialog>
  );
}

function CreateBotForm({
  models,
  domainState,
  isSubmitting = false,
  errorMessage = null,
  onCreate,
  onCancel,
}: Pick<
  CreateBotModalProps,
  "domainState" | "models" | "isSubmitting" | "errorMessage" | "onCreate"
> & {
  onCancel: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const occupiedLooks = domainState && occupiedBotLooks(domainState);
  const [portrait, setPortrait] = useState<DraftPortrait>(() => initialPortrait(occupiedLooks));
  const look = portrait.kind === "neighbor" ? lookFromDraft(portrait) : null;
  const taken = look !== null && isLookTaken(look, occupiedLooks);
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const nameId = useId();
  const currentModel = models.some((model) => model.id === modelId) ? modelId : null;

  const handleUploadPortrait = (file: File) => {
    setPortrait({ kind: "upload", file });
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string" && reader.result.length > 0) {
        setUploadPreviewUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  return (
    <form
      data-relation="relation-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!isSubmitting && !taken && name.trim())
          onCreate({
            name: name.trim(),
            portrait,
            modelId: currentModel,
          });
      }}
    >
      <div data-relation="relation-body">
        <PortraitPicker
          selected={portrait.kind === "neighbor" ? portrait.id : null}
          disabled={isSubmitting}
          onPick={(id) => {
            setPortrait(look ? draftFromLook({ ...look, id }) : { kind: "neighbor", id });
            setUploadPreviewUrl(null);
          }}
          onUpload={handleUploadPortrait}
        />
        {look && (
          <BotLookPicker
            look={look}
            name={name}
            taken={taken}
            disabled={isSubmitting}
            onChange={(next) => setPortrait(draftFromLook(next))}
          />
        )}
        {portrait.kind === "upload" && (
          <div data-relation="config-identity">
            <PortraitStage
              src={uploadPreviewUrl}
              alt={portrait.file.name}
              variant="headshot"
              size={40}
              shape="soft-round"
              fallbackLabel={name.trim() || portrait.file.name}
            />
            <span data-relation="relation-note">{portrait.file.name}</span>
          </div>
        )}
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Name</T>
          </label>
          <Input
            id={nameId}
            required
            disabled={isSubmitting}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <OptionPicker
          label={gt("Default model")}
          options={models}
          value={currentModel}
          disabled={isSubmitting}
          onChange={setModelId}
          emptyLabel={gt("No default model")}
        />
        {currentModel === null && (
          <p data-relation="relation-note">
            <T>You can save this Bot now. Choose a model before chatting.</T>
          </p>
        )}
        {errorMessage ? (
          <Alert variant="error">
            <WarningCircle size={16} aria-hidden="true" />
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}
      </div>
      <CreationActions
        onCancel={onCancel}
        disabled={!name.trim() || taken}
        submitting={isSubmitting}
        label={isSubmitting ? <T>Creating Bot…</T> : <T>Create Bot</T>}
      />
    </form>
  );
}
