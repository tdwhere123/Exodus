import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { T } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { useEnvironmentScope } from "~/environments/access";
import { newExodusRequestId } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import { useTaskDraftReview, workspaceCollaboration } from "~/environments/workspace/collaboration";
import {
  matchTimelineTaskDraftReview,
  TaskDraftProposalReview,
} from "~/domains/files/writer-status/FileWriterBanner";
import { ExtensionInstallCard } from "../ExtensionInstallCard";
import { unwrapToolOutput } from "../richActionFeedback";

// Keep the asynchronous command/receipt lifecycle outside React rendering. A
// command failure is not evidence that the decision did not commit.
async function settleTaskDraftDecision(
  submit: () => Promise<unknown>,
  refreshReceipt: () => void,
  release: () => void,
): Promise<void> {
  try {
    await submit();
    refreshReceipt();
  } catch {
    refreshReceipt();
  } finally {
    release();
  }
}

function ConnectedTaskDraftReview(props: {
  readonly environmentId: EnvironmentId;
  readonly row: TimelineWindowItem;
  readonly reference: { readonly reviewId: string; readonly manifestDigest: string };
  readonly canDecideSource: boolean;
}) {
  const access = useFilesystemReadAccess(props.environmentId);
  const read = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const write = useEnvironmentScope(props.environmentId, AuthFilesystemWriteScope);
  const query = useTaskDraftReview(
    access.canReadFiles ? props.environmentId : null,
    access.canReadFiles ? props.reference.reviewId : null,
  );
  const command = useAtomCommand(workspaceCollaboration.decideDraftTaskReview, {
    reportFailure: false,
  });
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const review =
    access.canReadFiles && query.isSuccess && !query.isPending
      ? matchTimelineTaskDraftReview(query.data, props.environmentId, props.row, props.reference)
      : null;
  const decide = async (decision: "apply" | "reject") => {
    if (
      !review ||
      review.receipt ||
      !props.canDecideSource ||
      !read ||
      !operate ||
      !write ||
      inFlight.current ||
      uncertain
    )
      return;
    inFlight.current = true;
    setPending(true);
    await settleTaskDraftDecision(
      () =>
        command({
          environmentId: props.environmentId,
          input: {
            reviewId: review.reviewId,
            manifestDigest: review.manifestDigest,
            requestId: RequestId.make(newExodusRequestId()),
            decision,
          },
        }),
      () => {
        // Never redo a possibly committed decision. Query the real receipt.
        setUncertain(true);
        query.refresh();
      },
      () => {
        inFlight.current = false;
        setPending(false);
      },
    );
  };
  if (!review)
    return (
      <p role="status">
        <T>Review preview unavailable.</T>
      </p>
    );
  return (
    <TaskDraftProposalReview
      review={review}
      decision={
        props.canDecideSource && read && operate && write && review.receipt === null
          ? {
              pending,
              uncertain,
              onApply: () => void decide("apply"),
              onReject: () => void decide("reject"),
              onRefresh: query.refresh,
            }
          : undefined
      }
    />
  );
}

function renderTaskDraftReviewReference(input: {
  readonly row: TimelineWindowItem;
  readonly environmentId: EnvironmentId | null;
  readonly conversationId?: ConversationId | undefined;
}): ReactNode {
  const { row, environmentId } = input;
  const { item, runId, conversationId, projectId } = row;
  if (
    item.type !== "dynamic_tool" ||
    item.status !== "completed" ||
    item.outputOmitted ||
    resolveExodusMcpToolId(item.toolName) !== "exodus_file_draft" ||
    environmentId === null ||
    input.conversationId !== conversationId ||
    runId === null ||
    projectId === null
  )
    return null;
  const output = unwrapToolOutput(item.output);
  if (
    output?.operation !== "submit_task" ||
    output.status !== "proposed" ||
    typeof output.reviewId !== "string" ||
    !output.reviewId ||
    output.reviewId.length > 128 ||
    typeof output.manifestDigest !== "string" ||
    !/^[a-f0-9]{64}$/.test(output.manifestDigest)
  )
    return null;
  if (output.reused === true)
    return (
      <p role="status">
        <T>Existing task proposal reused.</T>
      </p>
    );
  return (
    <ConnectedTaskDraftReview
      key={JSON.stringify([environmentId, output.reviewId, output.manifestDigest])}
      environmentId={environmentId}
      row={row}
      canDecideSource={output.reused === false}
      reference={{ reviewId: output.reviewId, manifestDigest: output.manifestDigest }}
    />
  );
}
export function renderTimelineToolReceipt(input: {
  readonly row: TimelineWindowItem;
  readonly environmentId: EnvironmentId | null;
  readonly conversationId?: ConversationId | undefined;
}): ReactNode | undefined {
  const { item, runId, conversationId } = input.row;
  if (item.type === "dynamic_tool" && resolveExodusMcpToolId(item.toolName) === "exodus_file_draft")
    return renderTaskDraftReviewReference(input);
  if (
    item.type === "dynamic_tool" &&
    resolveExodusMcpToolId(item.toolName) === "exodus_extensions" &&
    input.environmentId !== null &&
    input.conversationId === conversationId &&
    runId
  ) {
    const requestId = unwrapToolOutput(item.output)?.requestId;
    if (typeof requestId !== "string" || !requestId || requestId.length > 128) return null;
    return (
      <ExtensionInstallCard
        environmentId={input.environmentId}
        conversationId={conversationId}
        runId={runId}
        requestId={requestId}
      />
    );
  }
  return undefined;
}
