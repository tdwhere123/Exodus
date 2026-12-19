import { useAtomValue } from "@effect/atom-react";
import {
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestInputs,
  secretRequestLink,
  secretRequestPrivacyNote,
  secretRequestSources,
  secretRequestValue,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@exodus/client-runtime/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";

import { serverEnvironment } from "~/environments/server";
import { useAtomCommand } from "~/rpc/atomHooks";
import { ArrowSquareOut, Eye, EyeSlash } from "~/ui/icons";
import { Spinner } from "~/ui/layout/spinner";
import {
  CRISP_TRANSITION,
  INSTANT_TRANSITION,
  useExodusReducedMotion,
} from "~/ui/motion/motionTokens";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import "../timeline.css";

export type SecretRequestAnswerOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: unknown }
  | boolean
  | void;

export interface TimelineSecretRequestCardProps {
  readonly item: SecretRequestItem;
  readonly visibility?: "local" | "inherited" | "synthetic" | undefined;
  readonly sources?: ReadonlyArray<SecretRequestSource> | undefined;
  readonly defaultMode?: "value" | "reference" | undefined;
  readonly initialError?: string | null | undefined;
  readonly onAnswer?:
    | ((
        reply: SecretRequestReply,
      ) => Promise<SecretRequestAnswerOutcome> | SecretRequestAnswerOutcome)
    | undefined;
}

const NO_SOURCES: ReadonlyArray<SecretRequestSource> = [];
const nullServerConfigAtom = Atom.make(null);

const MODE_PILL_SPRING = {
  type: "spring",
  stiffness: 460,
  damping: 34,
} as const;

export async function executeSecretAnswer(
  onAnswer: NonNullable<TimelineSecretRequestCardProps["onAnswer"]>,
  reply: SecretRequestReply,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: unknown }> {
  try {
    const result = await onAnswer(reply);
    if (result === false) {
      return { ok: false, failure: undefined };
    }
    if (typeof result === "object" && result !== null && "ok" in result) {
      return result;
    }
    return { ok: true };
  } catch (failure) {
    return { ok: false, failure };
  }
}

function PendingSecretRequestForm({
  item,
  sources,
  defaultMode = "value",
  initialError = null,
  onAnswer,
}: {
  readonly item: SecretRequestItem;
  readonly sources: ReadonlyArray<SecretRequestSource>;
  readonly defaultMode?: "value" | "reference" | undefined;
  readonly initialError?: string | null | undefined;
  readonly onAnswer: TimelineSecretRequestCardProps["onAnswer"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const baseId = useId();
  const reducedMotion = useExodusReducedMotion();
  const [mode, setMode] = useState<"value" | "reference">(defaultMode);
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealedByKey, setRevealedByKey] = useState<Record<string, boolean>>({});
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [referenceText, setReferenceText] = useState("");
  const [submittingAction, setSubmittingAction] = useState<"save" | "decline" | null>(null);
  const [committed, setCommitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const formRef = useRef<HTMLFormElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- scrubs the mounted DOM inputs and invalidates late answers when the form leaves.
  useLayoutEffect(() => {
    mountedRef.current = true;
    const formElement = formRef.current;
    return () => {
      mountedRef.current = false;
      if (formElement) {
        for (const input of formElement.querySelectorAll("input")) {
          input.value = "";
          input.defaultValue = "";
        }
      }
    };
  }, []);

  const inputs = secretRequestInputs(item, resolve);
  const privacyNote = secretRequestPrivacyNote(item, resolve);
  const setupLink = secretRequestLink(item);
  const canUseReference = sources.length > 0 && item.fields === undefined;
  const effectiveMode = canUseReference ? mode : "value";
  const activeSource =
    sources.find((candidate) => candidate.id === selectedSourceId) ?? sources[0] ?? null;

  const candidateReply: SecretRequestReply | null =
    effectiveMode === "reference"
      ? activeSource === null
        ? null
        : { type: "reference", source: activeSource, reference: referenceText }
      : { type: "save", values };

  const validatedSaveInput =
    candidateReply === null ? null : secretRequestAnswerInput(item, candidateReply);
  const showReferenceSyntaxHint =
    effectiveMode === "reference" &&
    activeSource !== null &&
    referenceText.trim().length > 0 &&
    validatedSaveInput === null;

  const isBusy = submittingAction !== null || committed;
  const disabled = !onAnswer || isBusy;

  const clearSensitiveDraft = () => {
    setValues({});
    setReferenceText("");
    setRevealedByKey({});
  };

  const submitReply = async (reply: SecretRequestReply) => {
    if (!onAnswer || inFlightRef.current || isBusy) return;
    if (secretRequestAnswerInput(item, reply) === null) return;
    const actionKind = reply.type === "decline" ? "decline" : "save";
    inFlightRef.current = true;
    clearSensitiveDraft();
    setSubmittingAction(actionKind);
    setErrorMessage(null);

    const outcome = await executeSecretAnswer(onAnswer, reply);
    inFlightRef.current = false;
    if (!mountedRef.current) return;

    if (outcome.ok) {
      setCommitted(true);
      return;
    }
    setSubmittingAction(null);
    setErrorMessage(secretRequestFailureMessage(outcome.failure, resolve));
  };

  return (
    <>
      <header data-slot="timeline-secret-request-header">
        <span data-slot="timeline-secret-request-title">{item.label}</span>
        {setupLink !== null ? (
          <a
            href={setupLink.href}
            target="_blank"
            rel="noopener noreferrer"
            data-slot="timeline-secret-request-link"
          >
            <span>{setupLink.host}</span>
            <ArrowSquareOut size={12} aria-hidden="true" />
          </a>
        ) : null}
      </header>

      {item.reason.trim().length > 0 ? (
        <p data-slot="timeline-secret-request-reason">{item.reason}</p>
      ) : null}

      <form
        ref={formRef}
        data-slot="timeline-secret-request-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (candidateReply !== null) {
            void submitReply(candidateReply);
          }
        }}
      >
        <div data-slot="timeline-request-well">
          {canUseReference ? (
            <div
              role="tablist"
              aria-label={gt("Secret input method")}
              data-slot="timeline-secret-mode-bar"
            >
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === "value"}
                data-slot="timeline-secret-mode-tab"
                data-active={effectiveMode === "value" ? "true" : undefined}
                disabled={disabled}
                onClick={() => {
                  setMode("value");
                  setReferenceText("");
                  setErrorMessage(null);
                }}
              >
                {effectiveMode === "value" ? (
                  <motion.span
                    aria-hidden="true"
                    layoutId={`secret-mode-pill-${baseId}`}
                    data-slot="timeline-secret-mode-pill"
                    transition={reducedMotion ? INSTANT_TRANSITION : MODE_PILL_SPRING}
                  />
                ) : null}
                <span data-slot="timeline-secret-mode-label">
                  <T>Enter value</T>
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={effectiveMode === "reference"}
                data-slot="timeline-secret-mode-tab"
                data-active={effectiveMode === "reference" ? "true" : undefined}
                disabled={disabled}
                onClick={() => {
                  setMode("reference");
                  setValues({});
                  setRevealedByKey({});
                  setErrorMessage(null);
                }}
              >
                {effectiveMode === "reference" ? (
                  <motion.span
                    aria-hidden="true"
                    layoutId={`secret-mode-pill-${baseId}`}
                    data-slot="timeline-secret-mode-pill"
                    transition={reducedMotion ? INSTANT_TRANSITION : MODE_PILL_SPRING}
                  />
                ) : null}
                <span data-slot="timeline-secret-mode-label">
                  <T>Vault reference</T>
                </span>
              </button>
            </div>
          ) : null}

          {effectiveMode === "reference" && activeSource !== null ? (
            <div data-slot="timeline-request-fields">
              {sources.length > 1 ? (
                <div data-slot="timeline-request-field">
                  <label htmlFor={`${baseId}-provider`} data-slot="timeline-request-field-label">
                    <T>Provider</T>
                  </label>
                  <Select
                    value={activeSource.id}
                    onValueChange={(next) => {
                      if (typeof next === "string") {
                        setSelectedSourceId(next);
                        setErrorMessage(null);
                      }
                    }}
                    disabled={disabled}
                  >
                    <SelectTrigger id={`${baseId}-provider`} size="compact">
                      <SelectValue>{activeSource.label}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {sources.map((source) => (
                        <SelectItem key={source.id} value={source.id}>
                          {source.label}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : (
                <span data-slot="timeline-request-field-label">{activeSource.label}</span>
              )}

              <div data-slot="timeline-request-field">
                <Input
                  id={`${baseId}-reference`}
                  aria-label={gt("{provider} reference", { provider: activeSource.label })}
                  aria-invalid={showReferenceSyntaxHint ? true : undefined}
                  type="text"
                  font="mono"
                  size="compact"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={disabled}
                  placeholder={activeSource.referencePlaceholder}
                  value={referenceText}
                  onChange={(event) => {
                    setReferenceText(event.currentTarget.value);
                    if (errorMessage !== null) setErrorMessage(null);
                  }}
                />
                {showReferenceSyntaxHint ? (
                  <p data-slot="timeline-secret-hint">{activeSource.invalidReferenceMessage}</p>
                ) : null}
              </div>
            </div>
          ) : (
            <div data-slot="timeline-request-fields">
              {inputs.map((input, index) => {
                const fieldId = `${baseId}-field-${index}`;
                const currentValue = secretRequestValue(values, input.key);
                const isRevealed = revealedByKey[input.key] === true;
                const showFieldLabel = item.fields !== undefined;

                return (
                  <div key={input.key || "__single__"} data-slot="timeline-request-field">
                    {showFieldLabel ? (
                      <label htmlFor={fieldId} data-slot="timeline-request-field-label">
                        {input.label}
                      </label>
                    ) : null}
                    <div data-slot="timeline-secret-input-row">
                      <Input
                        id={fieldId}
                        aria-label={showFieldLabel ? undefined : input.label}
                        type={input.secret && !isRevealed ? "password" : "text"}
                        font={input.secret ? "mono" : "default"}
                        size="compact"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={disabled}
                        placeholder={input.placeholder}
                        value={currentValue}
                        onChange={(event) => {
                          const nextText = event.currentTarget.value;
                          setValues((previous) => ({ ...previous, [input.key]: nextText }));
                          if (errorMessage !== null) setErrorMessage(null);
                        }}
                      />
                      {input.secret ? (
                        <button
                          type="button"
                          data-slot="timeline-secret-visibility-btn"
                          aria-label={
                            isRevealed
                              ? gt("Hide {label}", { label: input.label })
                              : gt("Show {label}", { label: input.label })
                          }
                          aria-pressed={isRevealed}
                          disabled={disabled}
                          onClick={() =>
                            setRevealedByKey((previous) => ({
                              ...previous,
                              [input.key]: !isRevealed,
                            }))
                          }
                        >
                          {isRevealed ? (
                            <EyeSlash size={14} aria-hidden="true" />
                          ) : (
                            <Eye size={14} aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <p data-slot="timeline-secret-privacy">{privacyNote}</p>
        </div>

        {errorMessage !== null ? (
          <p data-slot="timeline-runtime-request-error" role="alert">
            {errorMessage}
          </p>
        ) : null}

        {onAnswer ? (
          <div data-slot="timeline-runtime-request-actions">
            <Button
              type="button"
              size="compact"
              variant="secondary"
              disabled={disabled}
              onClick={() => void submitReply({ type: "decline" })}
            >
              {isBusy && submittingAction === "decline" ? (
                <Spinner size="xs" aria-hidden="true" />
              ) : null}
              <T>Decline</T>
            </Button>
            <Button
              type="submit"
              size="compact"
              variant="default"
              disabled={disabled || validatedSaveInput === null}
            >
              {isBusy && submittingAction === "save" ? (
                <Spinner size="xs" aria-hidden="true" />
              ) : null}
              <T>Save</T>
            </Button>
          </div>
        ) : null}
      </form>
    </>
  );
}

function PresentSecretRequestForm(props: ComponentProps<typeof PendingSecretRequestForm>) {
  const isPresent = useIsPresent();
  return isPresent ? <PendingSecretRequestForm {...props} /> : null;
}

export function TimelineSecretRequestCard({
  item,
  visibility = "local",
  sources = NO_SOURCES,
  defaultMode,
  initialError,
  onAnswer,
}: TimelineSecretRequestCardProps) {
  const resolve = useMessages();
  const reducedMotion = useExodusReducedMotion();
  const display = secretRequestDisplay(item, visibility, resolve);
  const isPending = display.kind === "pending";

  const tone =
    display.kind === "pending-elsewhere"
      ? "expired"
      : display.kind === "answered" && display.outcome === "saved"
        ? "resolved"
        : "closed";

  return (
    <section
      data-slot="timeline-secret-request"
      data-request-status={isPending ? "pending" : item.secretStatus}
      data-display-kind={!isPending ? display.kind : undefined}
      data-delivery={isPending ? (item.delivery ?? "secretRef") : undefined}
      data-folded={!isPending ? "true" : undefined}
      aria-label={item.label}
    >
      <AnimatePresence initial={false} mode="wait">
        {!isPending ? (
          <motion.div
            key="folded"
            layout="position"
            data-slot="timeline-request-folded"
            initial={reducedMotion ? false : { opacity: 0, y: -3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -3 }}
            transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            <div data-slot="timeline-request-receipt" data-locked="true">
              <div data-slot="timeline-request-receipt-main">
                <span
                  data-slot="timeline-request-receipt-dot"
                  data-tone={tone}
                  aria-hidden="true"
                />
                <span data-slot="timeline-request-receipt-title">{item.label}</span>
              </div>
              <div data-slot="timeline-request-receipt-trailing">
                <span data-slot="timeline-request-receipt-status" data-tone={tone}>
                  {display.label}
                </span>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="pending"
            layout="position"
            data-slot="timeline-request-surface"
            initial={reducedMotion ? false : { opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.99, y: -3 }}
            transition={reducedMotion ? INSTANT_TRANSITION : CRISP_TRANSITION}
          >
            <PresentSecretRequestForm
              key={`${item.threadId}:${item.id}`}
              item={item}
              sources={sources}
              defaultMode={defaultMode}
              initialError={initialError}
              onAnswer={onAnswer}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

export function ConnectedTimelineSecretRequestCard({
  item,
  environmentId,
  visibility = "local",
}: {
  readonly item: SecretRequestItem;
  readonly environmentId: EnvironmentId | null;
  readonly visibility?: "local" | "inherited" | "synthetic" | undefined;
}) {
  const resolve = useMessages();
  const serverConfig = useAtomValue(
    environmentId === null
      ? nullServerConfigAtom
      : serverEnvironment.configValueAtom(environmentId),
  );
  const answerCommand = useAtomCommand(serverEnvironment.answerSecretRequest, {
    reportFailure: false,
    reportDefect: false,
  });

  const sources =
    serverConfig === null
      ? NO_SOURCES
      : secretRequestSources(serverConfig, serverConfig.settings.secretProviders, resolve);

  const handleAnswer =
    environmentId === null
      ? undefined
      : async (reply: SecretRequestReply): Promise<SecretRequestAnswerOutcome> => {
          const input = secretRequestAnswerInput(item, reply);
          if (input === null) {
            return { ok: false, failure: undefined };
          }
          const result = await answerCommand({ environmentId, input });
          if (result._tag === "Failure") {
            return { ok: false, failure: Cause.squash(result.cause) };
          }
          return { ok: true };
        };

  return (
    <TimelineSecretRequestCard
      item={item}
      visibility={visibility}
      sources={sources}
      onAnswer={handleAnswer}
    />
  );
}
