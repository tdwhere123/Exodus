import { T, useGT, useLocale } from "gt-react";

import { Cpu, Pause } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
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

type PausedQueueBarProps = {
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

export function PausedQueueBar(props: PausedQueueBarProps) {
  const gt = useGT();
  const chinese = useLocale().startsWith("zh");
  const { isPaused, heldCount, pauseVersion } = props.pausedQueue;
  if (!isPaused) return null;

  const inFlight = props.inFlight || props.failure?.kind === "unknown";
  const promptStale = props.dispositionPromptOpen && props.dispositionPauseVersion !== pauseVersion;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="warning" aria-busy={inFlight}>
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <Pause />
          </ComposerBanner.Icon>
          <ComposerBanner.Content role="status">
            {chinese
              ? gt("已停止 · {count} 条排队已暂停", { count: heldCount })
              : gt("Stopped · {count} queued paused", { count: heldCount })}
          </ComposerBanner.Content>
          <ComposerBanner.Actions>
            {props.dispositionPromptOpen ? (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={inFlight || promptStale}
                  onClick={() =>
                    props.onDisposition({
                      kind: "resume_then_send",
                      expectedPauseVersion: props.dispositionPauseVersion,
                    })
                  }
                >
                  {chinese ? gt("恢复队列并发送") : gt("Resume & send")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={inFlight || promptStale}
                  onClick={() =>
                    props.onDisposition({
                      kind: "clear_and_send",
                      expectedPauseVersion: props.dispositionPauseVersion,
                    })
                  }
                >
                  {chinese ? gt("清空队列并发送") : gt("Clear & send")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={props.inFlight}
                  onClick={props.onCancelDisposition}
                >
                  {chinese ? gt("取消") : gt("Cancel")}
                </Button>
              </>
            ) : (
              <>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={inFlight}
                  onClick={() => props.onResume(pauseVersion)}
                >
                  {chinese ? gt("继续") : gt("Resume")}
                </Button>
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={inFlight}
                  onClick={() => props.onClear(pauseVersion)}
                >
                  {chinese ? gt("清空") : gt("Clear")}
                </Button>
              </>
            )}
          </ComposerBanner.Actions>
        </ComposerBanner.Row>
        <ComposerBanner.Body>
          <QueueActionFeedback
            failure={promptStale ? { kind: "conflict", reason: "version_conflict" } : props.failure}
          />
        </ComposerBanner.Body>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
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
    <ComposerBanner.Attachment>
      <ComposerBanner.Root variant="info">
        <ComposerBanner.Row layout="wrap-actions">
          <ComposerBanner.Icon>
            <Cpu />
          </ComposerBanner.Icon>
          <ComposerBanner.Content role="status" className="flex-wrap">
            <T>Waiting for host resources</T>
            {resourceWait.status === "stale" ? (
              <span data-slot="conversation-queue-detail">
                <ComposerBanner.Separator />
                <T>Host telemetry is stale</T>
              </span>
            ) : (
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
            )}
          </ComposerBanner.Content>
        </ComposerBanner.Row>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
