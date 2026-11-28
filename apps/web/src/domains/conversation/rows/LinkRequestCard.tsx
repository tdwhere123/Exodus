import {
  ANOTHER_ADDRESS,
  type LinkableMachine,
  linkDestination,
  linkRequestAnswerInput,
  linkRequestDefaultAccess,
  linkRequestDisplay,
  linkRequestInitialMachine,
  type LinkRequestItem,
  linkRequestTarget,
  linkRequestTargetName,
  rankMachinesByHint,
} from "@exodus/client-runtime/host/connection";
import { AuthMcpClientAccess } from "@exodus/contracts/access";
import type { OrchestrationV2ProjectedTurnItem } from "@exodus/contracts/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { use, useId, useRef, useState, type ReactNode } from "react";

import type { MessageResolver } from "~/i18n/messages";

import { cn } from "~/ui/cn";
import { Check, Globe, Link, Minus, X } from "~/ui/icons";
import { Alert, AlertDescription, AlertTitle } from "~/ui/layout/alert";
import { ScrollArea } from "~/ui/layout/scroll-area";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Radio, RadioGroup } from "~/ui/primitives/radio-group";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { AnimatedHeight } from "~/ui/surfaces/AnimatedHeight";

import { WorkLogRow } from "./WorkLog";
import { WorkRowsHostContext } from "./workRowContext";

export type LinkRequestAnswerOutcome =
  | { readonly status: "ok" }
  | { readonly status: "interrupted" }
  | { readonly status: "error"; readonly message: string };

export type LinkRequestMintOutcome =
  | { readonly status: "minted"; readonly pairingCode: string }
  | { readonly status: "error"; readonly message: string };

export interface LinkRequestCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: LinkRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly canAnswer?: boolean | undefined;
  readonly machines?: ReadonlyArray<LinkableMachine> | undefined;
  readonly loadMachines?: ((open: boolean) => ReadonlyArray<LinkableMachine>) | undefined;
  readonly canMintForTarget?: ((targetId: EnvironmentId | null) => boolean) | undefined;
  readonly onMintPairingCode?:
    | ((targetId: EnvironmentId, access: AuthMcpClientAccess) => Promise<LinkRequestMintOutcome>)
    | undefined;
  readonly onSubmitAnswer?:
    | ((
        input: NonNullable<ReturnType<typeof linkRequestAnswerInput>>,
      ) => Promise<LinkRequestAnswerOutcome>)
    | undefined;
  readonly accessLabel?: ((access: AuthMcpClientAccess) => string) | undefined;
  readonly renderAccessPicker?:
    | ((props: {
        readonly value: AuthMcpClientAccess;
        readonly disabled: boolean;
        readonly onChange: (access: AuthMcpClientAccess) => void;
      }) => ReactNode)
    | undefined;
  readonly renderAddressWarning?: ((props: { readonly address: string }) => ReactNode) | undefined;
  readonly renderMachineBadge?:
    | ((props: { readonly machine: LinkableMachine }) => ReactNode)
    | undefined;
  readonly renderMachineIcon?:
    | ((props: { readonly machine: LinkableMachine; readonly className: string }) => ReactNode)
    | undefined;
}

const picksMachine = (item: LinkRequestItem) =>
  item.environmentId === undefined && item.url === undefined;

function defaultAccessLabel(access: AuthMcpClientAccess, resolve: MessageResolver): string {
  switch (access) {
    case "read-only":
      return resolve(msg("Read only"));
    case "auto-accept-edits":
      return resolve(msg("Accept edits"));
    case "auto":
      return resolve(msg("Auto"));
    case "approval-required":
      return resolve(msg("Ask"));
    case "full-access":
      return resolve(msg("Full access"));
  }
}

export function LinkRequestCard(props: LinkRequestCardProps) {
  const host = use(WorkRowsHostContext);
  const messages = useMessages();
  if (props.onSubmitAnswer === undefined && host?.renderConnectedLinkRequestCard) {
    return host.renderConnectedLinkRequestCard({
      environmentId: props.environmentId,
      item: props.item,
      visibility: props.visibility,
    });
  }
  const { item } = props;
  const display = linkRequestDisplay(
    item,
    props.visibility,
    (access: AuthMcpClientAccess) =>
      props.accessLabel?.(access) ?? defaultAccessLabel(access, messages),
    messages,
  );
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? Link
        : display.outcome === "linked"
          ? Check
          : display.outcome === "failed"
            ? X
            : Minus;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-(color:--ex-text-muted)" aria-hidden />}
        label={display.label}
      />
    );
  }
  return <PendingLinkRequest {...props} />;
}

function PendingLinkRequest(props: LinkRequestCardProps) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAnswer = props.canAnswer ?? false;
  const target = linkRequestTargetName(item, messages);

  const decline = async () => {
    const input = linkRequestAnswerInput(item, { type: "decline" });
    if (input === null || !props.onSubmitAnswer) return;
    setDeclining(true);
    setError(null);
    const outcome = await props.onSubmitAnswer(input).finally(() => setDeclining(false));
    if (outcome.status === "error") {
      setError(outcome.message);
    }
  };

  return (
    <div
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-(--ex-radius-card) border border-(--ex-border) bg-(--ex-surface) p-4"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-(color:--ex-text)">
          {item.url === undefined
            ? gt("Link a machine to this environment")
            : gt("Link {target} to this environment", { target })}
        </p>
        {item.reason.trim() ? (
          <p className="text-sm text-(color:--ex-text-muted)">{item.reason}</p>
        ) : null}
      </div>
      {error !== null ? (
        <p role="alert" className="text-xs text-(color:--ex-error)">
          {error}
        </p>
      ) : null}
      {canAnswer ? (
        <div className="flex min-w-0 items-center justify-end gap-2">
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={declining || !props.onSubmitAnswer}
            onClick={() => void decline()}
          >
            <T>Decline</T>
          </Button>
          <Button type="button" size="xs" disabled={declining} onClick={() => setOpen(true)}>
            {picksMachine(item) ? gt("Choose machine…") : gt("Review link…")}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-(color:--ex-text-muted)">
          <T>Only a session that manages access here can answer this.</T>
        </p>
      )}
      <LinkRequestDialog {...props} open={open} onOpenChange={setOpen} />
    </div>
  );
}

type LinkStep = "machine" | "access";

function LinkStepsHeader({
  steps,
  currentStep,
  summaries,
  isStepDisabled,
  onStepChange,
}: {
  readonly steps: readonly string[];
  readonly currentStep: number;
  readonly summaries: readonly (string | null)[];
  readonly isStepDisabled: (index: number) => boolean;
  readonly onStepChange: (index: number) => void;
}) {
  const gt = useGT();
  return (
    <ol
      className="grid auto-cols-fr grid-flow-col gap-1 rounded-(--ex-radius-card) bg-(--ex-canvas) p-1 ring-1 ring-(--ex-border)"
      role="list"
      aria-label={gt("Setup progress")}
    >
      {steps.map((step, index) => (
        <li key={step} className="min-w-0">
          <button
            type="button"
            disabled={isStepDisabled(index)}
            className={cn(
              "flex w-full min-w-0 items-center gap-2 rounded-(--ex-radius-row) px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) max-sm:justify-center max-sm:px-2",
              "cursor-pointer hover:bg-(--ex-surface) disabled:cursor-default disabled:hover:bg-transparent",
              index === currentStep &&
                "bg-(--ex-surface) text-(color:--ex-text) shadow-(--ex-shadow-subtle) ring-1 ring-inset ring-(--ex-border)",
            )}
            aria-current={index === currentStep ? "step" : undefined}
            aria-label={
              index < currentStep && summaries[index]
                ? gt("{step}, step {number}, {summary}", {
                    step,
                    number: index + 1,
                    summary: summaries[index],
                  })
                : gt("{step}, step {number}", { step, number: index + 1 })
            }
            onClick={() => onStepChange(index)}
          >
            <span
              className={cn(
                "grid size-5 shrink-0 place-items-center rounded-(--ex-radius-pill) text-sm font-medium ring-1",
                index < currentStep
                  ? "bg-(--ex-action-bg) text-(color:--ex-action-fg) ring-(--ex-action-bg)"
                  : index === currentStep
                    ? "bg-(--ex-surface-subtle) text-(color:--ex-accent) ring-(--ex-accent)/40"
                    : "bg-(--ex-surface) text-(color:--ex-text-muted) ring-(--ex-border)",
              )}
              aria-hidden
            >
              {index < currentStep ? <Check className="size-3.5 shrink-0" /> : index + 1}
            </span>
            <span
              className={cn(
                "min-w-0 truncate text-sm font-medium max-sm:hidden",
                index === currentStep ? "text-(color:--ex-text)" : "text-(color:--ex-text-muted)",
              )}
            >
              {step}
              {index < currentStep && summaries[index] ? `: ${summaries[index]}` : null}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}

function DefaultLinkAddressWarning({ address }: { readonly address: string }) {
  return (
    <Alert variant="warning">
      <AlertTitle>
        <T>Check this address</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          This app cannot confirm it is one of your machines. The pairing code you paste is sent
          there.
        </T>
        <span className="block break-all">{linkDestination(address)}</span>
      </AlertDescription>
    </Alert>
  );
}

function DefaultLinkAccessPicker({
  value,
  disabled,
  accessLabel,
  onChange,
}: {
  readonly value: AuthMcpClientAccess;
  readonly disabled: boolean;
  readonly accessLabel: (access: AuthMcpClientAccess) => string;
  readonly onChange: (access: AuthMcpClientAccess) => void;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium text-(color:--ex-text)">
        <T>What agents here may do there</T>
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next as AuthMcpClientAccess);
        }}
      >
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue>{accessLabel(value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {AuthMcpClientAccess.literals.map((option) => (
            <SelectItem key={option} value={option}>
              {accessLabel(option)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function LinkRequestDialog(
  props: LinkRequestCardProps & {
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
  },
) {
  const { item } = props;
  const gt = useGT();
  const messages = useMessages();
  const formId = useId();
  const pickMachine = picksMachine(item);
  const listed = props.loadMachines?.(props.open) ?? props.machines ?? [];
  const machines = rankMachinesByHint(listed, item.hint);
  const [choice, setChoice] = useState<string | null>(null);
  const [address, setAddress] = useState(item.url ?? "");
  const [access, setAccess] = useState<AuthMcpClientAccess>(() => linkRequestDefaultAccess(item));
  const [pairingCode, setPairingCode] = useState("");
  const [step, setStep] = useState<LinkStep>("machine");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mintFailed, setMintFailed] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const inFlight = useRef(false);
  const selected = choice ?? linkRequestInitialMachine(item, machines);
  const target = linkRequestTarget(item, machines, selected, messages);
  const targetName =
    target.kind === "machine" ? target.label : linkRequestTargetName(item, messages);
  const unnamed =
    item.url === undefined &&
    !(
      target.kind === "machine" &&
      machines.some((machine) => machine.environmentId === target.environmentId)
    );
  const targetId = target.kind === "machine" ? target.environmentId : null;
  const needsAddress =
    target.kind === "address" || (target.kind === "machine" && target.urls.length === 0);
  const canMint =
    targetId !== null &&
    !needsAddress &&
    (props.canMintForTarget?.(targetId) ?? false) &&
    !mintFailed.has(targetId);
  const asksAddress = needsAddress && item.url === undefined;
  const useExisting = target.kind === "machine" && target.linked;
  const steps: ReadonlyArray<LinkStep> =
    pickMachine || asksAddress ? ["machine", "access"] : ["access"];
  const current: LinkStep = steps.includes(step) ? step : "access";
  const machineReady =
    target.kind !== "none" && (useExisting || !needsAddress || address.trim().length > 0);
  const ready = machineReady && (useExisting || canMint || pairingCode.trim().length > 0);

  const reset = () => {
    setChoice(null);
    setAddress(item.url ?? "");
    setAccess(linkRequestDefaultAccess(item));
    setPairingCode("");
    setStep("machine");
    setError(null);
  };

  const close = () => {
    props.onOpenChange(false);
    reset();
  };

  const prepareAnswer = async () => {
    if (target.kind === "none") return null;
    if (target.kind === "machine" && target.linked) {
      return linkRequestAnswerInput(item, {
        type: "use-existing",
        environmentId: target.environmentId,
      });
    }
    let code = pairingCode;
    if (canMint && targetId !== null && props.onMintPairingCode) {
      const minted = await props.onMintPairingCode(targetId, access);
      if (minted.status === "error") {
        setMintFailed((failed) => new Set(failed).add(targetId));
        setError(minted.message);
        return null;
      }
      code = minted.pairingCode;
    }
    return linkRequestAnswerInput(item, {
      type: "link",
      target: target.kind === "machine" && target.urls.length > 0 ? target : { url: address },
      access,
      pairingCode: code,
    });
  };

  const submit = async () => {
    if (inFlight.current || target.kind === "none" || !props.onSubmitAnswer) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const input = await prepareAnswer();
    const outcome = input === null ? null : await props.onSubmitAnswer(input);
    inFlight.current = false;
    setBusy(false);
    if (outcome === null) return;
    if (outcome.status === "ok") close();
    else if (outcome.status === "error") setError(outcome.message);
  };

  const finishesHere = current === "access" || useExisting;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        if (next) props.onOpenChange(true);
        else close();
      }}
    >
      <DialogPopup className="max-w-xl">
        <ScrollArea className="*:data-[slot=scroll-area-scrollbar]:data-[orientation=vertical]:my-4">
          <div className="flex min-h-0 flex-col">
            <DialogHeader>
              <DialogTitle>
                {pickMachine || unnamed
                  ? gt("Link a machine")
                  : gt("Link {targetName}", { targetName })}
              </DialogTitle>
              <DialogDescription>
                {gt(
                  "Agents here can then launch, message and wait on threads there. Revoke it in that machine's Sharing & access.",
                )}
              </DialogDescription>
              {steps.length > 1 && !useExisting ? (
                <LinkStepsHeader
                  steps={[
                    gt("Machine", { $context: "wizard step title" }),
                    gt("Access", { $context: "wizard step title" }),
                  ]}
                  currentStep={steps.indexOf(current)}
                  summaries={[target.kind === "none" ? null : targetName, null]}
                  isStepDisabled={(index) => busy || (index === 1 && !machineReady)}
                  onStepChange={(index) => {
                    const next = steps[index];
                    if (next !== undefined) setStep(next);
                  }}
                />
              ) : null}
            </DialogHeader>
            <div
              data-slot="dialog-panel"
              className="min-w-0 space-y-4 bg-(--ex-surface) px-6 py-5 ring-1 ring-(--ex-border)"
            >
              <AnimatedHeight holdHeight={busy}>
                <form
                  id={formId}
                  className="space-y-4"
                  autoComplete="off"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (finishesHere) void submit();
                    else if (machineReady) setStep("access");
                  }}
                >
                  {current === "machine" ? (
                    <>
                      {pickMachine ? (
                        <MachinePicker
                          machines={machines}
                          value={selected}
                          disabled={busy}
                          renderMachineIcon={props.renderMachineIcon}
                          renderMachineBadge={props.renderMachineBadge}
                          onChange={(next) => {
                            setChoice(next);
                            setError(null);
                          }}
                        />
                      ) : null}
                      {asksAddress ? (
                        <label className="block space-y-1.5">
                          <span className="block text-xs font-medium text-(color:--ex-text)">
                            <T>Address</T>
                          </span>
                          <Input
                            value={address}
                            onChange={(event) => setAddress(event.target.value)}
                            placeholder="https://machine.tailnet.ts.net"
                            disabled={busy}
                            nativeInput
                            spellCheck={false}
                          />
                          {target.kind === "machine" ? (
                            <span className="block text-xs text-(color:--ex-text-muted)">
                              {unnamed ? (
                                <T>
                                  This app has no address for a machine that another machine can
                                  reach. Enter its https or Tailscale address.
                                </T>
                              ) : (
                                <T>
                                  This app has no address for <Var>{target.label}</Var> that another
                                  machine can reach. Enter its https or Tailscale address.
                                </T>
                              )}
                            </span>
                          ) : null}
                        </label>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {item.url !== undefined && target.kind === "machine" ? (
                        <p className="truncate text-xs text-(color:--ex-text-muted)">{item.url}</p>
                      ) : null}
                      {useExisting ? null : (
                        <>
                          {needsAddress ? (
                            props.renderAddressWarning ? (
                              props.renderAddressWarning({ address })
                            ) : (
                              <DefaultLinkAddressWarning address={address} />
                            )
                          ) : null}
                          {canMint ? null : (
                            <label className="block space-y-1.5">
                              <span className="block text-xs font-medium text-(color:--ex-text)">
                                <T>Pairing code</T>
                              </span>
                              <Input
                                value={pairingCode}
                                onChange={(event) => setPairingCode(event.target.value)}
                                placeholder={gt("Paste the code")}
                                disabled={busy}
                                autoComplete="one-time-code"
                                nativeInput
                                spellCheck={false}
                              />
                              <span className="block text-xs text-(color:--ex-text-muted)">
                                {unnamed ? (
                                  <T>
                                    Create a link on a machine: Settings → Sharing & access →
                                    Authorized clients → Create link, then paste its code here.
                                  </T>
                                ) : (
                                  <T>
                                    Create a link on <Var>{targetName}</Var>: Settings → Sharing &
                                    access → Authorized clients → Create link, then paste its code
                                    here.
                                  </T>
                                )}
                              </span>
                            </label>
                          )}
                          {props.renderAccessPicker ? (
                            props.renderAccessPicker({
                              value: access,
                              onChange: setAccess,
                              disabled: busy,
                            })
                          ) : (
                            <DefaultLinkAccessPicker
                              value={access}
                              disabled={busy}
                              accessLabel={(option) =>
                                props.accessLabel?.(option) ?? defaultAccessLabel(option, messages)
                              }
                              onChange={setAccess}
                            />
                          )}
                        </>
                      )}
                    </>
                  )}
                  {useExisting ? (
                    <p className="text-xs text-(color:--ex-text-muted)">
                      <T>
                        This environment is already linked to <Var>{targetName}</Var>. The agent can
                        use that link as it is; change its access in Settings → Environments.
                      </T>
                    </p>
                  ) : null}
                  {error !== null ? (
                    <p role="alert" className="text-xs text-(color:--ex-error)">
                      {error}
                    </p>
                  ) : null}
                </form>
              </AnimatedHeight>
            </div>
            <DialogFooter variant="bare">
              {current === "access" && steps.length > 1 ? (
                <Button
                  variant="outline"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setStep("machine");
                    setError(null);
                  }}
                >
                  <T>Back</T>
                </Button>
              ) : (
                <Button variant="outline" type="button" disabled={busy} onClick={close}>
                  <T>Cancel</T>
                </Button>
              )}
              <Button
                form={formId}
                type="submit"
                disabled={
                  busy ||
                  props.onSubmitAnswer === undefined ||
                  (finishesHere ? !ready : !machineReady)
                }
              >
                {busy
                  ? gt("Linking…")
                  : useExisting
                    ? gt("Use this link")
                    : finishesHere
                      ? gt("Link", { $context: "verb, button that links two machines" })
                      : gt("Continue")}
              </Button>
            </DialogFooter>
          </div>
        </ScrollArea>
      </DialogPopup>
    </Dialog>
  );
}

/** The user's other machines, best match for the agent's hint first, then an address. */
function MachinePicker(props: {
  readonly machines: ReadonlyArray<LinkableMachine>;
  readonly value: string | null;
  readonly disabled: boolean;
  readonly renderMachineIcon?: LinkRequestCardProps["renderMachineIcon"];
  readonly renderMachineBadge?: LinkRequestCardProps["renderMachineBadge"];
  readonly onChange: (value: string) => void;
}) {
  const gt = useGT();
  const labelId = useId();
  return (
    <div className="space-y-2">
      <span id={labelId} className="block text-xs font-medium text-(color:--ex-text)">
        {gt("Machine", { $context: "label for a list of machines to choose from" })}
      </span>
      <RadioGroup
        aria-labelledby={labelId}
        value={props.value}
        disabled={props.disabled}
        onValueChange={(next) => props.onChange(next as string)}
      >
        {props.machines.map((machine) => (
          <label
            key={machine.environmentId}
            className="flex cursor-pointer items-center gap-2.5 rounded-(--ex-radius-row) border border-(--ex-border) px-3 py-2 text-sm text-(color:--ex-text)"
          >
            <Radio value={machine.environmentId} />
            {props.renderMachineIcon ? (
              props.renderMachineIcon({
                machine,
                className: "size-4 shrink-0 text-(color:--ex-text-muted)",
              })
            ) : (
              <Globe className="size-4 shrink-0 text-(color:--ex-text-muted)" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate font-medium">{machine.label}</span>
            {props.renderMachineBadge ? (
              props.renderMachineBadge({ machine })
            ) : machine.linked ? (
              <Badge variant="success" size="sm">
                <T>Linked</T>
              </Badge>
            ) : !machine.connected ? (
              <Badge variant="outline" size="sm">
                {machine.connectOnly ? gt("Connect relay") : gt("Not connected")}
              </Badge>
            ) : null}
          </label>
        ))}
        <label className="flex cursor-pointer items-center gap-2.5 rounded-(--ex-radius-row) border border-(--ex-border) px-3 py-2 text-sm text-(color:--ex-text)">
          <Radio value={ANOTHER_ADDRESS} />
          <span className="min-w-0 flex-1 font-medium">
            <T>Another address…</T>
          </span>
        </label>
      </RadioGroup>
    </div>
  );
}
