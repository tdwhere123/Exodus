import { useAtomValue } from "@effect/atom-react";
import {
  makeMainStopRunEnvelope,
  makeForkStopRunEnvelope,
  makeStopRoomMemberRunEnvelope,
  selectActiveRoomMembers,
  selectForkById,
  selectMainBindingForBot,
} from "@exodus/client-runtime/conversation";
import {
  selectRoomQueuePointer,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId, ThreadId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useState } from "react";

import { QueueActionFeedback, QueuePauseLabel } from "~/domains/interaction/queue/PausedQueueBar";
import { classifyQueueReceiptOutcome } from "~/domains/interaction/queue/queueController";
import type {
  ConversationQueueState,
  QueueReceiptOutcome,
} from "~/domains/interaction/queue/queueTypes";
import { useEnvironment } from "~/environments/environments";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { environmentThreadDetails } from "~/environments/threads";
import { ComposerStop } from "~/ui/icons";
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { Button } from "~/ui/primitives/button";

type Scope = ConversationQueueState["scope"];
type Attempt = NonNullable<ConversationQueueState["activeRun"]>;

function stopCommand(
  scope: Scope,
  { runId, attemptVersion }: Pick<Attempt, "runId" | "attemptVersion">,
) {
  const requestId = newExodusRequestId();
  switch (scope.kind) {
    case "main":
      return makeMainStopRunEnvelope({
        requestId,
        botId: scope.botId,
        runId,
        runAttemptVersion: attemptVersion,
      });
    case "fork":
      return makeForkStopRunEnvelope({
        requestId,
        forkConversationId: scope.forkConversationId,
        runId,
        expectedVersion: attemptVersion,
      });
    case "room_member":
      return makeStopRoomMemberRunEnvelope({
        requestId,
        roomId: scope.roomId,
        botId: scope.botId,
        runId,
        runAttemptVersion: attemptVersion,
      });
  }
}
interface RunProps {
  readonly environmentId: EnvironmentId;
  readonly scope: Scope;
  readonly name: string;
}
function StopAttempt({
  environmentId,
  scope,
  name,
  runId,
  attemptVersion,
}: RunProps & Pick<Attempt, "runId" | "attemptVersion">) {
  const gt = useGT();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [feedback, setFeedback] = useState<QueueReceiptOutcome | "pending" | null>(null);
  async function stop() {
    if (feedback === "pending") return;
    const command = stopCommand(scope, { runId, attemptVersion });
    setFeedback("pending");
    const result = await dispatch(environmentId, command).catch(() => null);
    setFeedback(
      result?._tag === "Success" &&
        result.value.requestId === command.requestId &&
        result.value.command === command.command
        ? classifyQueueReceiptOutcome(result.value)
        : { kind: "unknown" },
    );
  }
  return (
    <>
      <ThinkingDots label={gt("Running · {label}", { label: name })} />
      <Button
        variant="ghost"
        size="icon-sm-pill"
        aria-label={gt("Stop run")}
        title={name}
        aria-busy={feedback === "pending"}
        disabled={feedback === "pending"}
        onClick={() => void stop()}
      >
        <ComposerStop size={12} aria-hidden />
      </Button>
      {feedback && feedback !== "pending" && feedback.kind !== "success" && (
        <QueueActionFeedback failure={feedback} />
      )}
    </>
  );
}

function ThreadControls({ threadId, ...props }: RunProps & { readonly threadId: ThreadId }) {
  const queue = useAtomValue(
    environmentThreadDetails.queueWorkflowAtom({ environmentId: props.environmentId, threadId }),
  );
  const run = queue?.activeRun;
  if (!queue || (!run?.activeAttemptId && !queue.isHeld)) return null;
  return (
    <div data-focus-run="" role="group" aria-label={props.name}>
      {props.scope.kind === "room_member" && <span data-focus-member="">{props.name}</span>}
      {run?.activeAttemptId && (
        <StopAttempt
          key={run.activeAttemptId}
          {...props}
          runId={run.id}
          attemptVersion={run.activeAttemptId}
        />
      )}
      {queue.isHeld && (
        <span role="status">
          <QueuePauseLabel count={queue.queuedRuns.length} />
        </span>
      )}
    </div>
  );
}

/** A Room can have several live replies even after the draft recipients change. */
export function FocusRunControls({
  environmentId,
  state,
  conversation,
}: {
  readonly environmentId: EnvironmentId;
  readonly state: DomainProjectionState;
  readonly conversation: DomainProjectionState["conversations"][string];
}) {
  const environment = useEnvironment(environmentId);
  if (environment?.connection.phase !== "connected") return null;
  if (conversation.kind === "room") {
    const { roomId } = conversation;
    return selectActiveRoomMembers(state, roomId).map(({ botId }) => {
      const pointer = selectRoomQueuePointer(state, roomId, botId);
      const binding = pointer && state.bindings[pointer.bindingId];
      if (binding?.status !== "valid") return null;
      return (
        <ThreadControls
          key={binding.bindingId}
          environmentId={environmentId}
          scope={{ kind: "room_member", roomId, botId }}
          threadId={binding.threadId}
          name={state.bots[botId]?.name ?? botId}
        />
      );
    });
  }
  if (conversation.kind === "fork") {
    const fork = selectForkById(state, conversation.conversationId);
    return fork?.status === "active" ? (
      <ThreadControls
        key={fork.bindingId}
        environmentId={environmentId}
        scope={{ kind: "fork", forkConversationId: conversation.conversationId }}
        threadId={fork.threadId}
        name={fork.title ?? conversation.conversationId}
      />
    ) : null;
  }
  if (conversation.kind !== "main") return null;
  const { botId } = conversation;
  const binding = selectMainBindingForBot(state, botId);
  return binding?.status === "valid" ? (
    <ThreadControls
      key={binding.bindingId}
      environmentId={environmentId}
      scope={{ kind: "main", botId }}
      threadId={binding.threadId}
      name={state.bots[botId]?.name ?? botId}
    />
  ) : null;
}
