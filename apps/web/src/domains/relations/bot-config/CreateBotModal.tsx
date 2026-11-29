import { T, useGT } from "gt-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { NEIGHBOR_AVATARS, type NeighborAvatarId } from "~/assets/avatars/avatarCatalog";
import { UploadSimple } from "~/ui/icons";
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
import { Textarea } from "~/ui/primitives/textarea";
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
  heading,
  wide = false,
  children,
}: ModalControls & { heading: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        bottomStickOnMobile={false}
        data-relation="relation-dialog"
        data-ex-glass="dropdown"
        className="rounded-2xl"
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
  onPick,
  onUpload,
}: {
  selected: NeighborAvatarId | null;
  onPick: (id: NeighborAvatarId) => void;
  onUpload?: ((file: File) => void) | undefined;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const gt = useGT();
  return (
    <fieldset data-relation="portrait-picker">
      <legend>
        <T>Portrait</T>
      </legend>
      <div data-relation="portrait-options">
        {NEIGHBOR_AVATARS.map((avatar) => (
          <button
            type="button"
            data-ex-avatar-stage=""
            key={avatar.id}
            aria-label={gt("{name} portrait", { name: avatar.displayName })}
            aria-pressed={selected === avatar.id}
            onClick={() => onPick(avatar.id)}
          >
            <img src={avatar.headshot.src} alt="" />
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
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) onUpload(file);
              event.currentTarget.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="compact"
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
  onChange,
  emptyLabel,
}: {
  label: string;
  options: readonly ConfigOption[];
  value: string | null;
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
      <Select<string | null> items={items} value={value} onValueChange={onChange}>
        <SelectTrigger id={id} size="sm">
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
  label,
}: {
  onCancel: () => void;
  disabled: boolean;
  label: ReactNode;
}) {
  return (
    <footer data-relation="relation-actions">
      <Button type="button" variant="ghost" onClick={onCancel}>
        <T>Cancel</T>
      </Button>
      <Button type="submit" disabled={disabled}>
        {label}
      </Button>
    </footer>
  );
}

export function CreateBotModal({ open, onOpenChange, ...props }: CreateBotModalProps) {
  return (
    <RelationDialog open={open} onOpenChange={onOpenChange} heading={<T>Create Bot</T>}>
      {open && <CreateBotForm {...props} onCancel={() => onOpenChange(false)} />}
    </RelationDialog>
  );
}

function CreateBotForm({
  models,
  onCreate,
  onCancel,
}: Pick<CreateBotModalProps, "models" | "onCreate"> & { onCancel: () => void }) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [portrait, setPortrait] = useState<DraftPortrait>({ kind: "neighbor", id: "xi" });
  const [modelId, setModelId] = useState<string | null>(null);
  const [seed, setSeed] = useState("");
  const nameId = useId();
  const seedId = useId();
  const currentModel = models.some((model) => model.id === modelId) ? modelId : null;
  return (
    <form
      data-relation="relation-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim())
          onCreate({
            name: name.trim(),
            portrait,
            modelId: currentModel,
            personaSeed: seed.trim(),
          });
      }}
    >
      <div data-relation="relation-body">
        <PortraitPicker
          selected={portrait.kind === "neighbor" ? portrait.id : null}
          onPick={(id) => setPortrait({ kind: "neighbor", id })}
          onUpload={(file) => setPortrait({ kind: "upload", file })}
        />
        {portrait.kind === "upload" && (
          <span data-relation="relation-note">{portrait.file.name}</span>
        )}
        <div data-relation="relation-field">
          <label htmlFor={nameId}>
            <T>Name</T>
          </label>
          <Input id={nameId} required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <OptionPicker
          label={gt("Default model")}
          options={models}
          value={currentModel}
          onChange={setModelId}
          emptyLabel={gt("No default model")}
        />
        {currentModel === null && (
          <p data-relation="relation-note">
            <T>You can save this Bot now. Choose a model before chatting.</T>
          </p>
        )}
        <div data-relation="relation-field">
          <label htmlFor={seedId}>
            <T>Initial persona (optional)</T>
          </label>
          <Textarea id={seedId} rows={2} value={seed} onChange={(e) => setSeed(e.target.value)} />
        </div>
      </div>
      <CreationActions onCancel={onCancel} disabled={!name.trim()} label={<T>Create Bot</T>} />
    </form>
  );
}
