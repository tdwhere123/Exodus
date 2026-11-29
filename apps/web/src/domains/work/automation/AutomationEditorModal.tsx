import { T, useGT } from "gt-react";
import { useId, useRef, useState } from "react";
import { FormRow } from "~/ui/form/FormRow";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import type { AutomationEditorDraft, AutomationEditorModalProps } from "./automationTypes";
import "./automation.css";

type TriggerPreset = AutomationEditorDraft["triggerPreset"];

function SelectRow<Value extends string | null>({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: { value: Value; label: string }[];
  value: Value;
  onChange: (value: Value | null) => void;
}) {
  const id = useId();
  return (
    <FormRow
      label={label}
      htmlFor={id}
      control={
        <Select<Value> value={value} items={items} onValueChange={onChange}>
          <SelectTrigger id={id} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function AutomationEditorModal({
  open,
  onOpenChange,
  ...props
}: AutomationEditorModalProps) {
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        data-ex-glass="dropdown"
        className="rounded-2xl"
        data-automation-editor=""
        bottomStickOnMobile={false}
        initialFocus={nameRef}
      >
        <header>
          <DialogTitle>
            <T>New automation</T>
          </DialogTitle>
          <DialogDescription>
            <T>Choose what starts this automation.</T>
          </DialogDescription>
        </header>
        {open && <AutomationForm {...props} nameRef={nameRef} onOpenChange={onOpenChange} />}
      </DialogPopup>
    </Dialog>
  );
}

function AutomationForm({
  initialKind = "rule",
  initialResponsibleBotId = null,
  bots,
  onSubmit,
  onOpenChange,
  nameRef,
}: Omit<AutomationEditorModalProps, "open"> & {
  nameRef: React.RefObject<HTMLInputElement | null>;
}) {
  const gt = useGT();
  const nameId = useId();
  const detailId = useId();
  const [kind, setKind] = useState(initialKind);
  const [title, setTitle] = useState("");
  const [selectedTrigger, setTrigger] = useState<TriggerPreset | null>(null);
  const [detail, setDetail] = useState("");
  const [owner, setOwner] = useState(initialResponsibleBotId);
  const [delivery, setDelivery] = useState<AutomationEditorDraft["deliveryMode"]>("activity_only");
  const isRule = kind === "rule";
  const trigger = selectedTrigger ?? (isRule ? "weekday_morning" : "pr_issue_event");
  const triggers = {
    weekday_morning: gt("Weekdays · 09:00"),
    hourly: gt("Every hour"),
    pr_issue_event: gt("On PR & Issue updates"),
    webhook: gt("Incoming webhook"),
  } satisfies Record<TriggerPreset, string>;
  const botItems = [
    { value: null, label: gt("No responsible Bot (deterministic)") },
    ...(owner !== null && !bots.some((bot) => bot.id === owner)
      ? [{ value: owner, label: owner }]
      : []),
    ...bots.map((bot) => ({ value: bot.id, label: bot.name })),
  ];
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        onSubmit({
          kind,
          title: title.trim(),
          triggerPreset: trigger,
          scheduleSummary: [triggers[trigger], detail.trim()].filter(Boolean).join(" · "),
          responsibleBotId: isRule ? owner : null,
          deliveryMode: isRule ? delivery : "activity_only",
        });
        onOpenChange(false);
      }}
    >
      <SegmentedControl
        ariaLabel={gt("Kind")}
        items={[
          { id: "rule", label: <T>Automation rule</T> },
          { id: "subscription", label: <T>Environment subscription</T> },
        ]}
        value={kind}
        onValueChange={setKind}
      />
      <div data-slot="automation-editor-fields">
        <FormRow
          label={<T>Name</T>}
          htmlFor={nameId}
          control={
            <Input
              ref={nameRef}
              id={nameId}
              size="sm"
              value={title}
              onValueChange={setTitle}
              placeholder={isRule ? gt("Morning digest") : gt("PR review watch")}
            />
          }
        />
        <SelectRow<TriggerPreset>
          label={gt("Trigger")}
          value={trigger}
          items={(Object.keys(triggers) as TriggerPreset[]).map((value) => ({
            value,
            label: triggers[value],
          }))}
          onChange={setTrigger}
        />
        <FormRow
          label={<T>Details</T>}
          htmlFor={detailId}
          control={
            <Input
              id={detailId}
              size="sm"
              value={detail}
              onValueChange={setDetail}
              placeholder={gt("Optional schedule or filter details")}
            />
          }
        />
        {isRule && (
          <>
            <SelectRow
              label={gt("Responsible Bot")}
              items={botItems}
              value={owner}
              onChange={setOwner}
            />
            <FormRow
              label={<T>Delivery</T>}
              control={
                <SegmentedControl
                  ariaLabel={gt("Delivery")}
                  value={delivery}
                  onValueChange={setDelivery}
                  items={[
                    { id: "activity_only", label: <T>Quiet activity</T> },
                    { id: "report_to_chat", label: <T>Report in chat</T> },
                  ]}
                />
              }
            />
          </>
        )}
      </div>
      <footer>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <T>Cancel</T>
        </Button>
        <Button type="submit" disabled={!title.trim()}>
          <T>Create</T>
        </Button>
      </footer>
    </form>
  );
}
