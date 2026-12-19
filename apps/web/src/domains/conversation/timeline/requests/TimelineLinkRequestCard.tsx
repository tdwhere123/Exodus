import {
  ANOTHER_ADDRESS,
  linkRequestAnswerInput,
  linkRequestDefaultAccess,
  linkRequestDisplay,
  linkRequestFailureMessage,
  linkRequestInitialMachine,
  linkRequestTarget,
  linkRequestTargetName,
  rankMachinesByHint,
  type LinkableMachine,
  type LinkRequestItem,
} from "@exodus/client-runtime/host/connection";
import { AuthMcpClientAccess } from "@exodus/contracts/access";
import type { PeerLinkRequestAnswerInput } from "@exodus/contracts/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type Ref } from "react";

import type { MessageResolver } from "~/i18n/messages";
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

export type LinkRequestAnswerOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly failure: unknown }
  | boolean
  | void;

export type MintPairingCodeOutcome =
  | { readonly ok: true; readonly credential: string }
  | { readonly ok: false; readonly failure: unknown };

export interface TimelineLinkRequestCardProps {
  readonly item: LinkRequestItem;
  readonly visibility?: "local" | "inherited" | "synthetic" | undefined;
  readonly linkedEnvironmentsOffered?: boolean | undefined;
  readonly machines?: ReadonlyArray<LinkableMachine> | undefined;
  readonly initialChoice?: string | null | undefined;
  readonly initialError?: string | null | undefined;
  readonly onMintPairingCode?:
    | ((
        targetEnvironmentId: EnvironmentId,
        access: AuthMcpClientAccess,
      ) => Promise<MintPairingCodeOutcome>)
    | undefined;
  readonly onAnswer?:
    | ((
        input: PeerLinkRequestAnswerInput,
      ) => Promise<LinkRequestAnswerOutcome> | LinkRequestAnswerOutcome)
    | undefined;
}

const ACCESS_LABELS: Readonly<Record<AuthMcpClientAccess, string>> = {
  "read-only": msg("Read only"),
  "approval-required": msg("Supervised", {
    $context: "permission mode, agent asks before acting",
  }),
  "auto-accept-edits": msg("Auto-accept edits"),
  auto: msg("Auto", { $context: "permission mode, provider approves routine actions" }),
  "full-access": msg("Full access"),
};

const ACCESS_DESCRIPTIONS: Readonly<Record<AuthMcpClientAccess, string>> = {
  "read-only": msg("Read projects and threads. Cannot start, message or change anything."),
  "approval-required": msg("Ask before commands and file changes."),
  "auto-accept-edits": msg("Auto-approve edits, ask before other actions."),
  auto: msg("Supported providers approve routine actions; others still ask."),
  "full-access": msg("Allow commands and edits without prompts."),
};

const EMPTY_MACHINES: ReadonlyArray<LinkableMachine> = [];

function formatLinkAccessLabel(access: AuthMcpClientAccess, resolve: MessageResolver): string {
  return resolve(ACCESS_LABELS[access]);
}

function MonoFieldInput({
  id,
  type,
  ref,
  disabled,
  placeholder,
  value,
  onValue,
}: {
  readonly id: string;
  readonly type: "url" | "text";
  readonly ref?: Ref<HTMLInputElement>;
  readonly disabled: boolean;
  readonly placeholder: string;
  readonly value: string;
  readonly onValue: (value: string) => void;
}) {
  return (
    <Input
      ref={ref}
      id={id}
      type={type}
      font="mono"
      size="compact"
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      disabled={disabled}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onValue(event.currentTarget.value)}
    />
  );
}

function clearPairingCodeOnDetach(input: HTMLInputElement | null) {
  if (input === null) return;
  return () => {
    input.value = "";
    input.defaultValue = "";
  };
}

export async function executeLinkAnswer(
  onAnswer: NonNullable<TimelineLinkRequestCardProps["onAnswer"]>,
  input: PeerLinkRequestAnswerInput,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly failure: unknown }> {
  try {
    const result = await onAnswer(input);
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

export async function executeMintCode(
  onMint: NonNullable<TimelineLinkRequestCardProps["onMintPairingCode"]>,
  environmentId: EnvironmentId,
  access: AuthMcpClientAccess,
): Promise<MintPairingCodeOutcome> {
  try {
    return await onMint(environmentId, access);
  } catch (failure) {
    return { ok: false, failure };
  }
}

function PendingLinkRequestForm({
  item,
  heading,
  linkedEnvironmentsOffered,
  machines,
  initialChoice = null,
  initialError = null,
  onMintPairingCode,
  onAnswer,
}: {
  readonly item: LinkRequestItem;
  readonly heading: string;
  readonly linkedEnvironmentsOffered: boolean;
  readonly machines: ReadonlyArray<LinkableMachine>;
  readonly initialChoice?: string | null | undefined;
  readonly initialError?: string | null | undefined;
  readonly onMintPairingCode: TimelineLinkRequestCardProps["onMintPairingCode"];
  readonly onAnswer: TimelineLinkRequestCardProps["onAnswer"];
}) {
  const gt = useGT();
  const resolve = useMessages();
  const baseId = useId();

  const [userChoice, setUserChoice] = useState<string | null>(initialChoice);
  const [address, setAddress] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [access, setAccess] = useState<AuthMcpClientAccess>(() =>
    linkRequestDefaultAccess(item.requestedAccess === "read-only" ? item : {}),
  );
  const [mintFallbackByEnvId, setMintFallbackByEnvId] = useState<Record<string, boolean>>({});
  const [submittingAction, setSubmittingAction] = useState<"submit" | "decline" | null>(null);
  const [committed, setCommitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);
  const [previouslyOffered, setPreviouslyOffered] = useState(linkedEnvironmentsOffered);

  if (previouslyOffered !== linkedEnvironmentsOffered) {
    setPreviouslyOffered(linkedEnvironmentsOffered);
    if (!linkedEnvironmentsOffered) setPairingCode("");
  }

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const formRef = useRef<HTMLFormElement>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- invalidates pending credential mint and answer continuations when the form leaves.
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isBusy = submittingAction !== null || committed;
  const disabled = !onAnswer || isBusy;

  const submitAnswerPayload = async (
    payload: PeerLinkRequestAnswerInput | null,
    actionKind: "submit" | "decline",
  ) => {
    if (!onAnswer || payload === null || inFlightRef.current || isBusy) return;
    inFlightRef.current = true;
    setPairingCode("");
    setSubmittingAction(actionKind);
    setErrorMessage(null);

    const outcome = await executeLinkAnswer(onAnswer, payload);
    inFlightRef.current = false;
    if (!mountedRef.current) return;

    if (outcome.ok) {
      setCommitted(true);
      return;
    }
    setSubmittingAction(null);
    setErrorMessage(linkRequestFailureMessage(outcome.failure, resolve));
  };

  if (!linkedEnvironmentsOffered) {
    const declinePayload = linkRequestAnswerInput(item, { type: "decline" });
    return (
      <>
        <header data-slot="timeline-link-request-header">
          <span data-slot="timeline-link-request-title">{heading}</span>
        </header>
        {item.reason.trim().length > 0 ? (
          <p data-slot="timeline-link-request-reason">{item.reason}</p>
        ) : null}
        <p data-slot="timeline-link-disabled-notice">
          <T>Turn on Linked environments in Settings to connect another machine.</T>
        </p>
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
              onClick={() => void submitAnswerPayload(declinePayload, "decline")}
            >
              {isBusy && submittingAction === "decline" ? <Spinner size="xs" /> : null}
              <T>Decline</T>
            </Button>
          </div>
        ) : null}
      </>
    );
  }

  const rankedMachines = rankMachinesByHint(
    machines.filter((machine) => machine.linked || machine.urls.length > 0),
    item.hint,
  );
  const showMachinePicker = item.url === undefined && item.environmentId === undefined;
  const defaultChoice =
    linkRequestInitialMachine(item, rankedMachines) ??
    (showMachinePicker && rankedMachines.length === 0 ? ANOTHER_ADDRESS : null);
  const effectiveChoice = userChoice ?? defaultChoice;
  const target = linkRequestTarget(item, machines, effectiveChoice, resolve);

  const chosenMachine =
    target.kind === "machine"
      ? machines.find((candidate) => candidate.environmentId === target.environmentId)
      : undefined;

  const needsManualAddress =
    (target.kind === "address" && item.url === undefined) ||
    (target.kind === "machine" && !target.linked && target.urls.length === 0);

  const resolvedTargetForLink =
    target.kind === "address"
      ? { url: item.url ?? address }
      : target.kind === "machine"
        ? {
            environmentId: target.environmentId,
            label: target.label,
            urls: target.urls.length > 0 ? target.urls : address.trim().length > 0 ? [address] : [],
          }
        : null;

  const manualCode = pairingCode.trim();
  const canAutoMint =
    target.kind === "machine" &&
    !target.linked &&
    chosenMachine?.connected === true &&
    onMintPairingCode !== undefined &&
    mintFallbackByEnvId[target.environmentId] !== true &&
    (target.urls.length > 0 || address.trim().length > 0);

  const directLinkPayload =
    resolvedTargetForLink === null
      ? null
      : linkRequestAnswerInput(item, {
          type: "link",
          target: resolvedTargetForLink,
          access,
          pairingCode: manualCode,
        });

  const canSubmitLink = directLinkPayload !== null || (manualCode.length === 0 && canAutoMint);

  const handleLinkSubmit = async () => {
    if (!onAnswer || inFlightRef.current || isBusy) return;
    if (target.kind === "machine" && target.linked) {
      await submitAnswerPayload(
        linkRequestAnswerInput(item, {
          type: "use-existing",
          environmentId: target.environmentId,
        }),
        "submit",
      );
      return;
    }

    if (directLinkPayload !== null) {
      await submitAnswerPayload(directLinkPayload, "submit");
      return;
    }

    if (
      manualCode.length === 0 &&
      canAutoMint &&
      target.kind === "machine" &&
      resolvedTargetForLink !== null &&
      onMintPairingCode
    ) {
      const form = formRef.current;
      inFlightRef.current = true;
      setPairingCode("");
      setSubmittingAction("submit");
      setErrorMessage(null);

      const minted = await executeMintCode(onMintPairingCode, target.environmentId, access);
      if (!mountedRef.current) {
        inFlightRef.current = false;
        return;
      }
      if (formRef.current !== form) {
        inFlightRef.current = false;
        setSubmittingAction(null);
        return;
      }

      if (!minted.ok) {
        inFlightRef.current = false;
        setSubmittingAction(null);
        setMintFallbackByEnvId((previous) => ({ ...previous, [target.environmentId]: true }));
        setErrorMessage(linkRequestFailureMessage(minted.failure, resolve));
        return;
      }

      const mintedPayload = linkRequestAnswerInput(item, {
        type: "link",
        target: resolvedTargetForLink,
        access,
        pairingCode: minted.credential,
      });
      inFlightRef.current = false;
      setSubmittingAction(null);
      if (mintedPayload === null) {
        setErrorMessage(linkRequestFailureMessage(undefined, resolve));
        return;
      }
      await submitAnswerPayload(mintedPayload, "submit");
    }
  };

  const anotherAddressLabel = gt("Another address…");
  const machineSelectItems = [
    ...rankedMachines.map((machine) => ({
      value: machine.environmentId as string,
      label: machine.label,
    })),
    { value: ANOTHER_ADDRESS, label: anotherAddressLabel },
  ];
  const selectedMachineLabel =
    effectiveChoice === ANOTHER_ADDRESS
      ? anotherAddressLabel
      : rankedMachines.find((candidate) => candidate.environmentId === effectiveChoice)?.label;

  return (
    <>
      <header data-slot="timeline-link-request-header">
        <span data-slot="timeline-link-request-title">{heading}</span>
      </header>

      {item.reason.trim().length > 0 ? (
        <p data-slot="timeline-link-request-reason">{item.reason}</p>
      ) : null}

      <form
        ref={formRef}
        data-slot="timeline-link-request-form"
        onSubmit={(event) => {
          event.preventDefault();
          void handleLinkSubmit();
        }}
      >
        <div data-slot="timeline-request-well">
          <div data-slot="timeline-request-fields">
            {showMachinePicker && (rankedMachines.length > 0 || userChoice !== null) ? (
              <div data-slot="timeline-request-field">
                <label htmlFor={`${baseId}-machine`} data-slot="timeline-request-field-label">
                  <T>Machine</T>
                </label>
                <Select
                  value={effectiveChoice ?? ""}
                  items={machineSelectItems}
                  onValueChange={(next) => {
                    if (typeof next === "string" && next.length > 0) {
                      setUserChoice(next);
                      setPairingCode("");
                      setErrorMessage(null);
                    }
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger id={`${baseId}-machine`} size="compact">
                    <SelectValue placeholder={gt("Choose a machine…")}>
                      {selectedMachineLabel}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {rankedMachines.map((machine) => (
                      <SelectItem key={machine.environmentId} value={machine.environmentId}>
                        {machine.label}
                      </SelectItem>
                    ))}
                    <SelectItem value={ANOTHER_ADDRESS}>
                      <T>Another address…</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            ) : null}

            {target.kind === "machine" && target.linked ? (
              <p data-slot="timeline-link-existing-note">
                <T>
                  <Var>{target.label}</Var> is already linked to this environment.
                </T>
              </p>
            ) : (
              <>
                {needsManualAddress ? (
                  <div data-slot="timeline-request-field">
                    <label htmlFor={`${baseId}-address`} data-slot="timeline-request-field-label">
                      <T>Address</T>
                    </label>
                    <MonoFieldInput
                      id={`${baseId}-address`}
                      type="url"
                      disabled={disabled}
                      placeholder="https://machine.example.com"
                      value={address}
                      onValue={(next) => {
                        setAddress(next);
                        if (errorMessage !== null) setErrorMessage(null);
                      }}
                    />
                  </div>
                ) : null}

                <div data-slot="timeline-request-field">
                  <label htmlFor={`${baseId}-pairing`} data-slot="timeline-request-field-label">
                    <T>One-time pairing code</T>
                  </label>
                  <MonoFieldInput
                    ref={clearPairingCodeOnDetach}
                    id={`${baseId}-pairing`}
                    type="text"
                    disabled={disabled}
                    placeholder={
                      canAutoMint
                        ? gt("Optional: minted from connected session, or paste code")
                        : gt("Paste one-time pairing code")
                    }
                    value={pairingCode}
                    onValue={(next) => {
                      setPairingCode(next);
                      if (errorMessage !== null) setErrorMessage(null);
                    }}
                  />
                </div>

                <fieldset disabled={disabled} data-slot="timeline-link-access-fieldset">
                  <legend data-slot="timeline-request-field-label">
                    <T>Access level</T>
                  </legend>
                  <div data-slot="timeline-link-access-options">
                    {AuthMcpClientAccess.literals.map((option) => {
                      const selected = access === option;
                      const isFullAccess = option === "full-access";
                      return (
                        <label
                          key={option}
                          data-slot="timeline-link-access-option"
                          data-selected={selected ? "true" : undefined}
                          data-tone={isFullAccess ? "warning" : undefined}
                        >
                          <input
                            className="sr-only"
                            type="radio"
                            name={`${baseId}-access`}
                            value={option}
                            checked={selected}
                            onChange={() => {
                              setAccess(option);
                              if (errorMessage !== null) setErrorMessage(null);
                            }}
                          />
                          <span data-slot="timeline-runtime-option-indicator" aria-hidden="true" />
                          <span data-slot="timeline-runtime-option-copy">
                            <span data-slot="timeline-link-access-label">
                              {formatLinkAccessLabel(option, resolve)}
                            </span>
                            <small data-slot="timeline-runtime-option-desc">
                              {resolve(ACCESS_DESCRIPTIONS[option])}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              </>
            )}
          </div>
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
              onClick={() =>
                void submitAnswerPayload(
                  linkRequestAnswerInput(item, { type: "decline" }),
                  "decline",
                )
              }
            >
              {isBusy && submittingAction === "decline" ? (
                <Spinner size="xs" aria-hidden="true" />
              ) : null}
              <T>Decline</T>
            </Button>
            {target.kind === "machine" && target.linked ? (
              <Button type="submit" size="compact" variant="default" disabled={disabled}>
                {isBusy && submittingAction === "submit" ? (
                  <Spinner size="xs" aria-hidden="true" />
                ) : null}
                <T>Use existing link</T>
              </Button>
            ) : (
              <Button
                type="submit"
                size="compact"
                variant="default"
                disabled={disabled || !canSubmitLink}
              >
                {isBusy && submittingAction === "submit" ? (
                  <Spinner size="xs" aria-hidden="true" />
                ) : null}
                <T>Link machine</T>
              </Button>
            )}
          </div>
        ) : null}
      </form>
    </>
  );
}

function PresentLinkRequestForm(props: ComponentProps<typeof PendingLinkRequestForm>) {
  const isPresent = useIsPresent();
  return isPresent ? <PendingLinkRequestForm {...props} /> : null;
}

export function TimelineLinkRequestCard({
  item,
  visibility = "local",
  linkedEnvironmentsOffered = true,
  machines = EMPTY_MACHINES,
  initialChoice,
  initialError,
  onMintPairingCode,
  onAnswer,
}: TimelineLinkRequestCardProps) {
  const gt = useGT();
  const resolve = useMessages();
  const reducedMotion = useExodusReducedMotion();
  const display = linkRequestDisplay(
    item,
    visibility,
    (level) => formatLinkAccessLabel(level, resolve),
    resolve,
  );
  const targetName = linkRequestTargetName(item, resolve);
  const heading = gt("Link {target}", { target: targetName });
  const isPending = display.kind === "pending";

  const tone =
    display.kind === "pending-elsewhere"
      ? "expired"
      : display.kind === "answered" && display.outcome === "linked"
        ? "resolved"
        : display.kind === "answered" && display.outcome === "failed"
          ? "failed"
          : "closed";

  const isSelfContainedOutcome =
    display.kind === "answered" && (display.outcome === "linked" || display.outcome === "failed");

  return (
    <section
      data-slot="timeline-link-request"
      data-request-status={isPending ? "pending" : item.linkStatus}
      data-display-kind={!isPending ? display.kind : undefined}
      data-feature-enabled={isPending ? (linkedEnvironmentsOffered ? "true" : "false") : undefined}
      data-folded={!isPending ? "true" : undefined}
      aria-label={heading}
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
                <span data-slot="timeline-request-receipt-title">
                  {isSelfContainedOutcome ? display.label : heading}
                </span>
              </div>
              {!isSelfContainedOutcome ? (
                <div data-slot="timeline-request-receipt-trailing">
                  <span data-slot="timeline-request-receipt-status" data-tone={tone}>
                    {display.label}
                  </span>
                </div>
              ) : null}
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
            <PresentLinkRequestForm
              key={`${item.threadId}:${item.id}`}
              item={item}
              heading={heading}
              linkedEnvironmentsOffered={linkedEnvironmentsOffered}
              machines={machines}
              initialChoice={initialChoice}
              initialError={initialError}
              onMintPairingCode={onMintPairingCode}
              onAnswer={onAnswer}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
