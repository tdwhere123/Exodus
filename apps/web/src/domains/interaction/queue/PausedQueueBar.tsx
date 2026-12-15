import { T, useGT, useLocale } from "gt-react";
import { useEffect, useRef } from "react";

import { CaretDown, Cpu, Pause } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";

import type {
  ConversationQueueState,
  QueuedSendDisposition,
  QueueReceiptOutcome,
} from "./queueTypes";
import "./queue.css";

type QueueFailure = Exclude<QueueReceiptOutcome, { kind: "success" }>;

export function QueueActionFeedback({ failure }: { readonly failure: QueueFailure | undefined }) {
  if (!failure) return null;
  return (
    <p role="alert" data-slot="conversation-queue-feedback">
      {failure.kind === "conflict" ? (
        <T>The queue changed. Review its current state before trying again.</T>
      ) : failure.kind === "unknown" ? (
        <T>Waiting for the host to confirm the queue action.</T>
      ) : (
        <T>The queue action could not be completed.</T>
      )}
    </p>
  );
}

export interface QueueDisclosure {
  readonly listId: string;
  readonly expanded: boolean;
  readonly toggle: () => void;
}

type PausedQueueBarProps = {
  readonly disclosure?: QueueDisclosure | undefined;
  readonly pausedQueue: ConversationQueueState["pausedQueue"];
  readonly inFlight?: boolean;
  readonly failure?: QueueFailure;
  readonly onResume: (expectedPauseVersion: number) => void;
  readonly onClear: (expectedPauseVersion: number) => void;
} & (
  | { readonly dispositionPromptOpen?: false }
  | {
      readonly dispositionPromptOpen: true;
      readonly dispositionPauseVersion: number;
      readonly onDisposition: (choice: QueuedSendDisposition) => void;
      readonly onCancelDisposition: () => void;
    }
);

export function QueuePauseLabel({ count }: { readonly count: number }) {
  const gt = useGT();
  return count === 0 ? gt("Queue paused") : gt("Queue paused · {count} queued", { count });
}

export function PausedQueueBar(props: PausedQueueBarProps) {
  const gt = useGT();
  const { isPaused, heldCount, pauseVersion } = props.pausedQueue;
  const cancel = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Enter again must not submit a disposition before the user has chosen one.
  useEffect(() => {
    if (isPaused && props.dispositionPromptOpen) cancel.current?.focus({ preventScroll: true });
  }, [isPaused, props.dispositionPromptOpen]);
  if (!isPaused) return null;

  const inFlight = props.inFlight || props.failure?.kind === "unknown";
  const disclosure = props.disclosure;
  const promptStale = props.dispositionPromptOpen && props.dispositionPauseVersion !== pauseVersion;
  return (
    <div data-slot="queue-status">
      <div data-slot="queue-status-line">
        <span role="status">
          <Pause aria-hidden />
          {disclosure ? (
            <InlineButton
              tone="muted"
              touchTarget="padded"
              aria-expanded={disclosure.expanded}
              aria-controls={disclosure.listId}
              onClick={disclosure.toggle}
            >
              <QueuePauseLabel count={heldCount} />
              <CaretDown
                aria-hidden
                motion="crispDisclosure"
                className={disclosure.expanded ? undefined : "rotate-180"}
              />
            </InlineButton>
          ) : (
            <QueuePauseLabel count={heldCount} />
          )}
        </span>
        <div
          data-slot="queue-status-actions"
          aria-busy={props.inFlight}
          role="group"
          onKeyDown={(event) => {
            if (
              event.key !== "Escape" ||
              event.defaultPrevented ||
              !props.dispositionPromptOpen ||
              props.inFlight
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            props.onCancelDisposition();
          }}
        >
          {props.dispositionPromptOpen ? (
            <>
              <InlineButton
                touchTarget="padded"
                data-resume=""
                disabled={inFlight || promptStale}
                onClick={() =>
                  props.onDisposition({
                    kind: "resume_then_send",
                    expectedPauseVersion: props.dispositionPauseVersion,
                  })
                }
              >
                {gt("Resume & send")}
              </InlineButton>
              <InlineButton
                touchTarget="padded"
                tone="muted"
                disabled={inFlight || promptStale}
                onClick={() =>
                  props.onDisposition({
                    kind: "clear_and_send",
                    expectedPauseVersion: props.dispositionPauseVersion,
                  })
                }
              >
                {gt("Clear & send")}
              </InlineButton>
              <InlineButton
                ref={cancel}
                touchTarget="padded"
                tone="muted"
                disabled={props.inFlight}
                onClick={props.onCancelDisposition}
              >
                {gt("Cancel")}
              </InlineButton>
            </>
          ) : (
            <>
              <InlineButton
                touchTarget="padded"
                data-resume=""
                disabled={inFlight}
                onClick={() => props.onResume(pauseVersion)}
              >
                {gt("Resume")}
              </InlineButton>
              <InlineButton
                touchTarget="padded"
                tone="muted"
                disabled={inFlight}
                onClick={() => props.onClear(pauseVersion)}
              >
                {gt("Clear", { $context: "clear paused queue" })}
              </InlineButton>
            </>
          )}
        </div>
      </div>
      {props.inFlight && (
        <p role="status">
          <T>Waiting for server confirmation…</T>
        </p>
      )}
      <QueueActionFeedback
        failure={promptStale ? { kind: "conflict", reason: "version_conflict" } : props.failure}
      />
    </div>
  );
}

export function ResourceWaitBanner({
  resourceWait,
}: {
  readonly resourceWait: ConversationQueueState["resourceWait"];
}) {
  const gt = useGT();
  const locale = useLocale();
  if (resourceWait?.status !== "constrained" && resourceWait?.status !== "stale") return null;

  const percent = new Intl.NumberFormat(locale, { style: "percent" });
  const { totalBytes, limitingHeadroomBytes, availableBytes, cpuUtilization } = resourceWait;
  const headroom = limitingHeadroomBytes ?? availableBytes;
  const memory =
    headroom !== null && totalBytes !== null && totalBytes > 0
      ? gt("Memory headroom {percent}", { percent: percent.format(headroom / totalBytes) })
      : null;
  const cpu =
    cpuUtilization !== null
      ? gt("CPU utilization {percent}", { percent: percent.format(cpuUtilization) })
      : null;
  return (
    <div data-slot="queue-status">
      <div data-slot="queue-status-line" role="status">
        <Cpu aria-hidden />
        {resourceWait.status === "stale" ? (
          <T>Host telemetry is stale</T>
        ) : (
          <>
            <T>Waiting for host resources</T>
            <span data-slot="conversation-queue-detail">
              {resourceWait.containment === "unknown" && (
                <>
                  <ComposerBanner.Separator />
                  <T>Host resource limits are unknown</T>
                </>
              )}
              {memory !== null && (
                <>
                  <ComposerBanner.Separator />
                  {memory}
                </>
              )}
              {cpu !== null && (
                <>
                  <ComposerBanner.Separator />
                  {cpu}
                </>
              )}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
