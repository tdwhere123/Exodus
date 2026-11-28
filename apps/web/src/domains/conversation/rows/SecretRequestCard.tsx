import {
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestInputs,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestReference,
  secretRequestValue,
  type SecretRequestInput,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@exodus/client-runtime/access";
import type { SecretProviderId } from "@exodus/contracts/access";
import type { OrchestrationV2ProjectedTurnItem } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT, useMessages, Var } from "gt-react";
import { use, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { ArrowSquareOut, Check, Eye, EyeSlash, Lock, Minus, ShieldCheck } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/ui/primitives/input-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import { WorkLogRow } from "./WorkLog";
import { WorkRowsHostContext } from "./workRowContext";

export type SecretRequestAnswerOutcome =
  | { readonly status: "ok" }
  | { readonly status: "interrupted" }
  | { readonly status: "error"; readonly message: string };

export interface SecretRequestCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly sources?: ReadonlyArray<SecretRequestSource> | undefined;
  readonly onSubmitAnswer?:
    | ((
        input: NonNullable<ReturnType<typeof secretRequestAnswerInput>>,
      ) => Promise<SecretRequestAnswerOutcome>)
    | undefined;
  readonly renderSourceSelect?:
    | ((props: {
        readonly value: SecretProviderId | null;
        readonly sources: ReadonlyArray<SecretRequestSource>;
        readonly label: string;
        readonly disabled: boolean;
        readonly onValueChange: (provider: SecretProviderId | null) => void;
      }) => ReactNode)
    | undefined;
}

const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];
const STORED_VALUE_KEY = "__exodus_stored_value__";

export function SecretRequestCard(props: SecretRequestCardProps) {
  const host = use(WorkRowsHostContext);
  const messages = useMessages();
  if (props.onSubmitAnswer === undefined && host?.renderConnectedSecretRequestCard) {
    return host.renderConnectedSecretRequestCard({
      environmentId: props.environmentId,
      item: props.item,
      visibility: props.visibility,
    });
  }
  const { item } = props;
  const display = secretRequestDisplay(item, props.visibility, messages);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere" ? Lock : display.outcome === "saved" ? Check : Minus;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-(color:--ex-text-muted)" aria-hidden />}
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return <PendingSecretRequestForm {...props} />;
}

function DefaultSecretSourceSelect(props: {
  readonly value: SecretProviderId | null;
  readonly sources: ReadonlyArray<SecretRequestSource>;
  readonly label: string;
  readonly disabled: boolean;
  readonly onValueChange: (provider: SecretProviderId | null) => void;
}) {
  const gt = useGT();
  const label =
    props.value === null
      ? gt("Value", { $context: "secret source: a value typed in directly" })
      : (props.sources.find((source) => source.id === props.value)?.label ?? props.value);
  return (
    <Select
      value={props.value ?? STORED_VALUE_KEY}
      disabled={props.disabled}
      onValueChange={(next) =>
        props.onValueChange(
          next === STORED_VALUE_KEY || next === null ? null : (next as SecretProviderId),
        )
      }
    >
      <SelectTrigger
        size="sm"
        className="w-auto min-w-0 shrink-0"
        aria-label={gt("{label} source", { label: props.label })}
        title={label}
      >
        <SelectValue>{label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        <SelectItem value={STORED_VALUE_KEY}>
          {gt("Value", { $context: "secret source: a value typed in directly" })}
        </SelectItem>
        {props.sources.map((source) => (
          <SelectItem key={source.id} value={source.id}>
            {source.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function PendingSecretRequestForm(props: SecretRequestCardProps) {
  const { item } = props;
  const messages = useMessages();
  const formId = useId();
  const errorId = useId();
  const privacyId = useId();
  const multiple = item.fields !== undefined;
  const sources = multiple ? NO_SOURCES : (props.sources ?? NO_SOURCES);
  const [sourceId, setSourceId] = useState<SecretProviderId | null>(null);
  const source = sources.find((candidate) => candidate.id === sourceId) ?? null;
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [reference, setReference] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter and click can both submit before a render.
  const inFlight = useRef(false);
  const inputs = secretRequestInputs(item, messages);
  const inputId = (index: number) => `${formId}-${index}`;
  const describedBy = error !== null ? `${privacyId} ${errorId}` : privacyId;
  const canSave =
    props.onSubmitAnswer !== undefined &&
    (source === null
      ? secretRequestAnswerInput(item, { type: "save", values }) !== null
      : reference.trim().length > 0);

  const send = async (reply: SecretRequestReply) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current || !props.onSubmitAnswer) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    // Clear masked inputs before unmount so password managers never save one-shot prompts.
    const typed = values;
    setValues({});
    const outcome = await props.onSubmitAnswer(input).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (outcome.status === "ok") {
      setReference("");
      return;
    }
    setValues(typed);
    if (outcome.status === "error") {
      setError(outcome.message);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (source === null) {
      void send({ type: "save", values });
    } else if (secretRequestReference(source, reference) === undefined) {
      setError(source.invalidReferenceMessage);
    } else {
      void send({ type: "reference", source, reference });
    }
  };

  const link = secretRequestLink(item);
  const field = (input: SecretRequestInput, index: number) => (
    <SecretRequestField
      key={input.key}
      id={inputId(index)}
      input={input}
      // A single input is labelled by the card title.
      label={multiple ? input.label : undefined}
      value={secretRequestValue(values, input.key)}
      disabled={submitting}
      invalid={error !== null}
      describedBy={describedBy}
      onChange={(value) => setValues((current) => ({ ...current, [input.key]: value }))}
    />
  );
  const saveButton = (
    <Button type="submit" disabled={submitting || !canSave}>
      <T>Save securely</T>
    </Button>
  );

  return (
    <form
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-(--ex-radius-card) border border-(--ex-border) bg-(--ex-surface) p-4"
      onSubmit={onSubmit}
      autoComplete="off"
      onClick={(event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest("input, button, a")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        const empty = inputs.findIndex((input) => !secretRequestValue(values, input.key).trim());
        document.getElementById(inputId(Math.max(empty, 0)))?.focus();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {multiple ? (
          <p className="text-sm font-medium text-(color:--ex-text)">{item.label}</p>
        ) : (
          <label htmlFor={inputId(0)} className="text-sm font-medium text-(color:--ex-text)">
            {item.label}
          </label>
        )}
        {item.reason.trim() ? (
          <p className="text-sm wrap-anywhere text-(color:--ex-text-muted)">{item.reason}</p>
        ) : null}
      </div>
      {link !== null ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Button
            variant="outline"
            size="sm"
            render={<a href={link.href} target="_blank" rel="noopener noreferrer" />}
          >
            <T>
              Open <Var>{link.host}</Var>
            </T>
            <ArrowSquareOut aria-hidden />
          </Button>
          {item.url !== undefined ? (
            <p className="font-mono text-xs wrap-anywhere text-(color:--ex-text-muted)">
              {item.url}
            </p>
          ) : null}
        </div>
      ) : null}
      {multiple ? (
        <div className="flex min-w-0 flex-col gap-2.5">{inputs.map(field)}</div>
      ) : (
        <div className="flex min-w-0 items-center gap-2">
          {sources.length > 0 ? (
            props.renderSourceSelect ? (
              props.renderSourceSelect({
                value: source?.id ?? null,
                sources,
                label: item.label,
                disabled: submitting,
                onValueChange: (next) => {
                  setSourceId(next);
                  setError(null);
                },
              })
            ) : (
              <DefaultSecretSourceSelect
                value={source?.id ?? null}
                sources={sources}
                label={item.label}
                disabled={submitting}
                onValueChange={(next) => {
                  setSourceId(next);
                  setError(null);
                }}
              />
            )
          ) : null}
          <div className="min-w-0 flex-1">
            {source === null ? (
              inputs.map(field)
            ) : (
              <Input
                id={inputId(0)}
                font="mono"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder={source.referencePlaceholder}
                value={reference}
                disabled={submitting}
                aria-invalid={error !== null || undefined}
                aria-describedby={describedBy}
                onChange={(event) => {
                  setReference(event.currentTarget.value);
                  setError(null);
                }}
              />
            )}
          </div>
          {saveButton}
        </div>
      )}
      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-(color:--ex-error)">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 grow basis-52 items-center gap-1.5 text-xs text-(color:--ex-text-muted)"
        >
          <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
          {secretRequestPrivacyNote(item, messages)}
        </p>
        <div className="ms-auto flex shrink-0 items-center gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={submitting || props.onSubmitAnswer === undefined}
            onClick={() => void send({ type: "decline" })}
          >
            <T>Decline</T>
          </Button>
          {multiple ? saveButton : null}
        </div>
      </div>
    </form>
  );
}

function SecretRequestField(props: {
  readonly id: string;
  readonly input: SecretRequestInput;
  readonly label: string | undefined;
  readonly value: string;
  readonly disabled: boolean;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (value: string) => void;
}) {
  const { input } = props;
  const gt = useGT();
  const [revealed, setRevealed] = useState(false);
  const masked = input.secret && !revealed;
  const control = (
    <InputGroup>
      <InputGroupInput
        id={props.id}
        type={masked ? "password" : "text"}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        placeholder={input.placeholder}
        value={props.value}
        disabled={props.disabled}
        aria-invalid={props.invalid || undefined}
        aria-describedby={props.describedBy}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
      {input.secret ? (
        <InputGroupAddon align="inline-end">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt("Show {label}", { label: input.label })}
            aria-pressed={revealed}
            disabled={props.disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setRevealed((current) => !current)}
          >
            {revealed ? <EyeSlash aria-hidden /> : <Eye aria-hidden />}
          </Button>
        </InputGroupAddon>
      ) : null}
    </InputGroup>
  );
  if (props.label === undefined) return control;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={props.id} className="text-xs font-medium text-(color:--ex-text-muted)">
        {props.label}
      </label>
      {control}
    </div>
  );
}
