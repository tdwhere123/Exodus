import {
  makeApproveProjectGrantRequestEnvelope,
  makeRejectProjectGrantRequestEnvelope,
} from "@exodus/client-runtime/access";
import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type { ProjectGrantRequest } from "@exodus/contracts/access";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import * as Cause from "effect/Cause";
import { T, useGT, useMessages } from "gt-react";
import { useRef, useState } from "react";

import { newExodusRequestId } from "~/environments/exodus";
import { cn } from "~/ui/cn";
import { Button } from "~/ui/primitives/button";

import "../timeline.css";

export interface TimelineProjectAccessCardProps {
  readonly request: ProjectGrantRequest;
  readonly botName: string;
  readonly projectPath: string;
  readonly projectTitle?: string | null | undefined;
  readonly isMainConversation: boolean;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<unknown>;
}

const isCommandReceipt = (value: unknown): value is CommandReceipt =>
  typeof value === "object" &&
  value !== null &&
  "receiptId" in value &&
  "command" in value &&
  "outcome" in value;

function extractDispatchFailure(
  raw: unknown,
  resolveMessage: ReturnType<typeof useMessages>,
  fallback: string,
): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  if ("_tag" in raw && raw._tag === "Failure" && "cause" in raw) {
    return (
      errorDisplayMessage(Cause.squash(raw.cause as Cause.Cause<unknown>), resolveMessage) ??
      fallback
    );
  }
  if ("_tag" in raw && raw._tag === "Success" && "value" in raw) {
    return extractDispatchFailure(raw.value, resolveMessage, fallback);
  }
  if (isCommandReceipt(raw) && raw.outcome.kind === "error") return fallback;
  if ("kind" in raw && (raw as { readonly kind?: unknown }).kind === "error") return fallback;
  return null;
}

function deriveFolderName(projectPath: string, projectTitle?: string | null): string {
  const title = projectTitle?.trim();
  if (title) return title;
  const trimmed = projectPath.trim();
  const normalized = trimmed.replace(/[\\/]+$/, "");
  return normalized
    ? (normalized.split(/[\\/]/).filter(Boolean).at(-1) ?? normalized)
    : projectPath;
}

function resolveDecision(
  status: ProjectGrantRequest["status"],
  localDecision: "approved" | "declined" | null,
): "approved" | "declined" | null {
  if (status === "approved") return "approved";
  if (status === "rejected" || status === "cancelled") return "declined";
  return localDecision;
}

async function dispatchProjectAccessDecision(input: {
  readonly request: ProjectGrantRequest;
  readonly access: "read" | "work";
  readonly decision: "approve" | "once" | "deny";
  readonly resolveMessage: ReturnType<typeof useMessages>;
  readonly fallback: string;
  readonly onDispatchEnvelope: (envelope: CommandEnvelope) => Promise<unknown>;
}): Promise<{
  readonly error: string | null;
  readonly decision: "approved" | "declined" | null;
}> {
  const base = {
    requestId: newExodusRequestId(),
    grantRequestId: input.request.requestId,
    expectedVersion: input.request.version,
  };
  const envelope =
    input.decision !== "deny"
      ? makeApproveProjectGrantRequestEnvelope({
          ...base,
          access: input.access,
          once: input.decision === "once",
        })
      : makeRejectProjectGrantRequestEnvelope(base);
  try {
    const failure = extractDispatchFailure(
      await input.onDispatchEnvelope(envelope),
      input.resolveMessage,
      input.fallback,
    );
    return {
      error: failure,
      decision: failure !== null ? null : input.decision !== "deny" ? "approved" : "declined",
    };
  } catch {
    return { error: input.fallback, decision: null };
  }
}

function AccessLevelToggle(props: {
  readonly value: "read" | "work";
  readonly disabled: boolean;
  readonly onChange: (next: "read" | "work") => void;
}) {
  const gt = useGT();
  return (
    <div
      role="radiogroup"
      aria-label={gt("Folder access level")}
      className="me-auto inline-flex items-center gap-0.5 rounded-(--ex-radius-row) bg-(--ex-well-bg) p-0.5"
    >
      {(["read", "work"] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={props.value === option}
          disabled={props.disabled}
          onClick={() => props.onChange(option)}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-(--ex-radius-control) border-0 px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-(--ex-focus-ring) disabled:pointer-events-none disabled:opacity-55",
            props.value === option
              ? "bg-(--ex-surface) text-(color:--ex-text) shadow-(--ex-shadow-subtle)"
              : "bg-transparent text-(color:--ex-text-muted) hover:text-(color:--ex-text)",
          )}
        >
          {option === "read" ? <T>Read-only</T> : <T>Read &amp; write</T>}
        </button>
      ))}
    </div>
  );
}

export function TimelineProjectAccessCard({
  request,
  botName,
  projectPath,
  projectTitle,
  isMainConversation,
  onDispatchEnvelope,
}: TimelineProjectAccessCardProps) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const [access, setAccess] = useState<"read" | "work">(request.requestedAccess ?? "read");
  const [busy, setBusy] = useState<"approve" | "once" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localDecision, setLocalDecision] = useState<"approved" | "declined" | null>(null);
  const inFlight = useRef(false);
  const folderName = deriveFolderName(projectPath, projectTitle);
  const heading = gt("{botName} requests access to {folderName}", { botName, folderName });
  const resolved = resolveDecision(request.status, localDecision);

  const submit = async (decision: "approve" | "once" | "deny") => {
    if (inFlight.current || resolved !== null) return;
    inFlight.current = true;
    setBusy(decision);
    setError(null);
    const fallback =
      decision !== "deny"
        ? gt("Could not approve folder access. Check that the folder is still available.")
        : gt("Could not decline folder access. Try again.");
    const result = await dispatchProjectAccessDecision({
      request,
      access,
      decision,
      resolveMessage,
      fallback,
      onDispatchEnvelope,
    });
    inFlight.current = false;
    setBusy(null);
    if (result.error !== null) setError(result.error);
    else if (result.decision !== null) setLocalDecision(result.decision);
  };

  return (
    <section
      data-slot="timeline-runtime-request"
      data-request-kind="project_access"
      data-request-status={resolved ?? "pending"}
      data-folded={resolved !== null ? "true" : undefined}
      aria-label={heading}
    >
      {resolved !== null ? (
        <div data-slot="timeline-request-folded">
          <div data-slot="timeline-request-receipt">
            <div data-slot="timeline-request-receipt-main">
              <span
                data-slot="timeline-request-receipt-dot"
                data-tone={resolved === "approved" ? "resolved" : "closed"}
                aria-hidden="true"
              />
              <span data-slot="timeline-request-receipt-title">
                {resolved === "approved"
                  ? gt("Allowed {botName} to access {folderName}", { botName, folderName })
                  : gt("Declined folder access")}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div data-slot="timeline-request-surface">
          <header data-slot="timeline-runtime-request-header">
            <span data-slot="timeline-runtime-request-title">{heading}</span>
            {request.projectId === null ? (
              <span data-slot="timeline-runtime-request-app">
                <T>New folder</T>
              </span>
            ) : null}
          </header>
          <div data-slot="timeline-runtime-request-detail">
            <bdi dir="ltr">{projectPath}</bdi>
          </div>
          {request.reason ? (
            <p
              className="whitespace-pre-wrap break-words"
              data-slot="timeline-runtime-request-reason"
            >
              {request.reason}
            </p>
          ) : null}
          {error ? (
            <p data-slot="timeline-runtime-request-error" role="alert">
              {error}
            </p>
          ) : null}
          <div data-slot="timeline-runtime-request-actions">
            {request.operation ? (
              <span className="me-auto text-xs">
                {access === "work" ? <T>Allow edits and commands</T> : <T>Read-only</T>}
              </span>
            ) : (
              <AccessLevelToggle value={access} disabled={busy !== null} onChange={setAccess} />
            )}
            <Button
              type="button"
              size="compact"
              variant="secondary"
              disabled={busy !== null}
              onClick={() => void submit("deny")}
            >
              <T>Decline</T>
            </Button>
            {request.operation &&
              !request.approvalScope &&
              request.projectId &&
              access === "work" && (
                <Button
                  type="button"
                  size="compact"
                  variant="secondary"
                  disabled={busy !== null}
                  onClick={() => void submit("once")}
                >
                  <T>Allow once</T>
                </Button>
              )}
            <Button
              type="button"
              size="compact"
              variant="default"
              disabled={busy !== null}
              onClick={() => void submit("approve")}
            >
              {request.operation ? (
                <T>Allow for project</T>
              ) : isMainConversation ? (
                <T>Allow &amp; continue</T>
              ) : (
                <T>Allow</T>
              )}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
