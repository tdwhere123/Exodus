import { grantKey } from "@exodus/client-runtime/protocol/projection";
import { ProjectAccessSelect } from "~/domains/relations/bot-config/ProjectAccessSelect";
import {
  makeApproveProjectGrantRequestEnvelope,
  makeGrantBotProjectEnvelope,
} from "@exodus/client-runtime/access";
import {
  makeSegmentSwitchProjectEnvelope,
  selectCurrentSegmentBindingForBot,
  selectMainPointerForBot,
} from "@exodus/client-runtime/conversation";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import type { BindingId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import { msg, T, useGT, Var } from "gt-react";
import { useState } from "react";

import { m } from "~/i18n/messages";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";

import { classifySegmentDispatchResult, formatSegmentCommandError } from "./headerController";
import type { ProjectGrantRequiredOutcome, SegmentDispatchInput } from "./headerTypes";
import "./header.css";

export interface ProjectGrantConfirmDialogProps {
  readonly blocker: ProjectGrantRequiredOutcome | null;
  readonly botName?: string | undefined;
  readonly projectName?: string | undefined;
  readonly domainState: DomainProjectionState;
  readonly onClose: () => void;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<unknown>;
  readonly createRequestId: () => string;
}

type ProjectGrantConfirmSubmissionResult =
  | { readonly kind: "completed"; readonly resumedSegmentBindingId: BindingId | null }
  | { readonly kind: "grant_failed"; readonly message: string }
  | { readonly kind: "switch_failed"; readonly message: string };

const isCommandReceipt = (value: unknown): value is CommandReceipt =>
  typeof value === "object" &&
  value !== null &&
  "receiptId" in value &&
  "command" in value &&
  "outcome" in value;

function classifyGrantStepResult(
  raw: unknown,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string } {
  if (typeof raw !== "object" || raw === null) {
    return { ok: true, value: undefined };
  }
  if ("_tag" in raw && raw._tag === "Failure" && "cause" in raw) {
    const squashed = Cause.squash(raw.cause as Cause.Cause<unknown>);
    return {
      ok: false,
      message:
        errorDisplayMessage(squashed, m) ?? m(msg("Could not grant project access. Try again.")),
    };
  }
  if ("_tag" in raw && raw._tag === "Success" && "value" in raw) {
    return classifyGrantStepResult(raw.value);
  }
  if (isCommandReceipt(raw)) {
    if (raw.outcome.kind === "error") {
      return { ok: false, message: formatSegmentCommandError(raw.outcome.error) };
    }
    return { ok: true, value: raw.outcome.value };
  }
  if ("outcome" in raw && typeof raw.outcome === "object" && raw.outcome !== null) {
    const outcome = raw.outcome as { readonly kind?: unknown; readonly value?: unknown };
    if (outcome.kind === "error") {
      return { ok: false, message: m(msg("Could not grant project access. Try again.")) };
    }
    return { ok: true, value: outcome.value };
  }
  return { ok: true, value: raw };
}

function readResumedSegmentBindingId(value: unknown): BindingId | null {
  if (typeof value !== "object" || value === null || !("resumedSegmentBindingId" in value)) {
    return null;
  }
  const id = (value as { readonly resumedSegmentBindingId?: unknown }).resumedSegmentBindingId;
  return typeof id === "string" && id.trim().length > 0 ? (id as BindingId) : null;
}

export async function submitProjectGrantConfirm(input: {
  readonly access?: "read" | "work";
  readonly blocker: ProjectGrantRequiredOutcome;
  readonly domainState: DomainProjectionState;
  readonly grantReason: string;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<unknown>;
  readonly createRequestId: () => string;
}): Promise<ProjectGrantConfirmSubmissionResult> {
  const { blocker, domainState, grantReason, onDispatchEnvelope, createRequestId } = input;
  const currentSegment = selectCurrentSegmentBindingForBot(domainState, blocker.botId);
  if (
    (!currentSegment && selectMainPointerForBot(domainState, blocker.botId)) ||
    blocker.currentBindingId !== (currentSegment?.binding.bindingId ?? null) ||
    (blocker.pointerVersion !== undefined &&
      blocker.pointerVersion !== (currentSegment?.currentBinding.version ?? null))
  ) {
    return {
      kind: "grant_failed",
      message: m(msg("Conversation segment changed elsewhere. Refresh and try again.")),
    };
  }
  const isPendingApproval = blocker.pendingRequest !== null;
  const grantEnvelope =
    blocker.pendingRequest !== null
      ? makeApproveProjectGrantRequestEnvelope({
          ...(input.access ? { access: input.access } : {}),
          requestId: createRequestId(),
          grantRequestId: blocker.pendingRequest.requestId,
          expectedVersion: blocker.pendingRequest.version,
        })
      : makeGrantBotProjectEnvelope({
          ...(input.access ? { access: input.access } : {}),
          requestId: createRequestId(),
          botId: blocker.botId,
          projectId: blocker.projectId,
          reason: grantReason,
          expectedVersion:
            domainState.grants[grantKey(blocker.botId, blocker.projectId)]?.revision ?? null,
        });

  let rawGrantResult: unknown;
  try {
    rawGrantResult = await onDispatchEnvelope(grantEnvelope);
  } catch (error) {
    return {
      kind: "grant_failed",
      message:
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : m(msg("Could not grant project access. Try again.")),
    };
  }

  const grantClassified = classifyGrantStepResult(rawGrantResult);
  if (!grantClassified.ok) {
    return { kind: "grant_failed", message: grantClassified.message };
  }

  if (isPendingApproval) {
    const resumedSegmentBindingId = readResumedSegmentBindingId(grantClassified.value);
    if (resumedSegmentBindingId !== null) {
      return { kind: "completed", resumedSegmentBindingId };
    }
  }

  const switchEnvelope = makeSegmentSwitchProjectEnvelope({
    requestId: createRequestId(),
    botId: blocker.botId,
    projectId: blocker.projectId,
    expectedVersion: currentSegment?.currentBinding.version ?? null,
  });

  let rawSwitchResult: unknown;
  try {
    rawSwitchResult = await onDispatchEnvelope(switchEnvelope);
  } catch (error) {
    const detail = error instanceof Error && error.message.trim().length > 0 ? error.message : null;
    return {
      kind: "switch_failed",
      message:
        detail ??
        m(
          msg(
            "Project access was granted, but switching this conversation failed. Try selecting the project again.",
          ),
        ),
    };
  }

  const switchOutcome = classifySegmentDispatchResult(rawSwitchResult as SegmentDispatchInput);
  if (switchOutcome.kind === "switched") {
    return { kind: "completed", resumedSegmentBindingId: switchOutcome.result.binding.bindingId };
  }
  const reason =
    switchOutcome.kind === "error"
      ? switchOutcome.message
      : m(msg("Try selecting the project again."));
  return {
    kind: "switch_failed",
    message: m(
      msg("Project access was granted, but switching this conversation did not complete: {reason}"),
      { reason },
    ),
  };
}

export function ProjectGrantConfirmDialog({
  blocker,
  botName: botNameProp,
  projectName: projectNameProp,
  domainState,
  onClose,
  onDispatchEnvelope,
  createRequestId,
}: ProjectGrantConfirmDialogProps) {
  const gt = useGT();
  const [choice, setChoice] = useState<{
    target: ProjectGrantRequiredOutcome;
    access: "read" | "work";
  } | null>(null);
  const access = choice && choice.target === blocker ? choice.access : "read";
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const botName =
    botNameProp ?? (blocker ? (domainState.bots[blocker.botId]?.name ?? gt("This Bot")) : "");
  const projectName = projectNameProp ?? blocker?.projectId ?? "";

  const handleConfirm = async () => {
    if (!blocker || submitting) return;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await submitProjectGrantConfirm({
      access,
      blocker,
      domainState,
      grantReason: gt("User granted project access to switch this conversation."),
      onDispatchEnvelope,
      createRequestId,
    });
    setSubmitting(false);
    if (result.kind === "completed") {
      onClose();
      return;
    }
    setErrorMessage(result.message);
  };

  return (
    <Dialog
      open={blocker !== null}
      onOpenChange={(open) => {
        if (!open && !submitting) {
          setErrorMessage(null);
          onClose();
        }
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Grant project access</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Allow <Var>{botName}</Var> to access <Var>{projectName}</Var> and switch this
              conversation into that project.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ProjectAccessSelect
            label={gt("Project access")}
            value={access}
            disabled={submitting}
            onChange={(next) => {
              if (blocker) setChoice({ target: blocker, access: next });
            }}
          />
          <p className="mt-2 text-xs text-(--ex-text-muted)">
            {access === "read"
              ? gt("Allow the Bot to read and search files in this project.")
              : gt(
                  "Allow the Bot to read and edit files in this project. Some actions still need separate approval.",
                )}
          </p>
        </DialogPanel>
        {errorMessage !== null ? (
          <DialogPanel>
            <div data-slot="restart-dialog-error" role="alert">
              <span>{errorMessage}</span>
            </div>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <Button variant="secondary" disabled={submitting} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button disabled={submitting} onClick={() => void handleConfirm()}>
            <T>Grant and switch</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
