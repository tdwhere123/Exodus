import type { TimelineWindowItem } from "@exodus/contracts/conversation";
import type { ConversationId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { resolveExodusMcpToolId } from "@exodus/shared/exodusMcpToolPresentation";
import { T } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@exodus/contracts/access";
import { RequestId } from "@exodus/contracts/protocol/identity";
import { environmentSession, useEnvironmentScope } from "~/environments/access";
import { environmentCatalog } from "~/connection/catalog";
import { newExodusRequestId } from "~/environments/exodus";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useFilesystemReadAccess } from "~/environments/workspace/filesystem";
import {
  useDraftProposalPublication,
  useTaskDraftReview,
  workspaceCollaboration,
} from "~/environments/workspace/collaboration";
import { Button } from "~/ui/primitives/button";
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

interface ConnectedTaskDraftReviewProps {
  readonly environmentId: EnvironmentId;
  readonly row: TimelineWindowItem;
  readonly reference: { readonly reviewId: string; readonly manifestDigest: string };
  readonly canDecideSource: boolean;
}

function ConnectedTaskDraftReview(props: ConnectedTaskDraftReviewProps) {
  const access = useFilesystemReadAccess(props.environmentId);
  const session = useAtomValue(environmentSession.verifiedSessionAtom(props.environmentId));
  const generation = useAtomValue(environmentCatalog.sessionGenerationAtom(props.environmentId));
  const read = useEnvironmentScope(props.environmentId, AuthOrchestrationReadScope);
  const fileRead = useEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const operate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const write = useEnvironmentScope(props.environmentId, AuthFilesystemWriteScope);
  // The exact review is private. Do not retain body or decision state across
  // subject, connection generation, permission, or timeline origin changes.
  if (access.error === null && (session === null || access.isPending))
    return (
      <p role="status">
        <T>Loading review…</T>
      </p>
    );
  if (
    session === null ||
    session === "unauthenticated" ||
    !session.authenticated ||
    !session.localSubjectId ||
    !access.canReadFiles ||
    !fileRead ||
    !read
  )
    return (
      <p role="status">
        <T>Review preview unavailable.</T>
      </p>
    );
  const scopeKey = JSON.stringify([
    props.environmentId,
    session.localSubjectId,
    generation,
    [...(session.permissions ?? session.scopes ?? [])].sort(),
    props.reference.reviewId,
    props.reference.manifestDigest,
    props.row.conversationId,
    props.row.bindingId,
    props.row.bindingGeneration,
    props.row.threadId,
    props.row.runId,
    props.row.projectId,
  ]);
  return (
    <TaskDraftReviewConnection
      key={scopeKey}
      {...props}
      scopeKey={scopeKey}
      canDecide={props.canDecideSource && operate && write}
    />
  );
}

function TaskDraftReviewConnection(
  props: ConnectedTaskDraftReviewProps & { readonly scopeKey: string; readonly canDecide: boolean },
) {
  const query = useTaskDraftReview(props.environmentId, props.reference.reviewId, props.scopeKey);
  const publication = useDraftProposalPublication(props.environmentId);
  const [seenPublication, setSeenPublication] = useState(publication);
  const [invalidatedAt, setInvalidatedAt] = useState<number | null>(
    query.isSuccess && !query.isPending ? query.dataUpdatedAt : null,
  );
  if (publication !== seenPublication) {
    setSeenPublication(publication);
    if (publication !== null) setInvalidatedAt(query.dataUpdatedAt);
  }
  const invalidated =
    invalidatedAt !== null &&
    !query.isPending &&
    query.error === null &&
    query.dataUpdatedAt === invalidatedAt;
  if (invalidatedAt !== null && !invalidated) setInvalidatedAt(null);
  const refreshPublication = useEffectEvent((published: typeof publication) => {
    if (published !== null || (query.isSuccess && !query.isPending)) query.refresh();
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Keep the exact review query atom synchronized with existing workspace publications; revalidate cached answers on mount.
  useEffect(() => {
    refreshPublication(publication);
  }, [publication]);
  // A subject-scoped query can have a cached answer at mount. Wait for a fresh
  // settled read before rendering any of it, then retain this scope's exact
  // answer while a subsequent refresh is in flight.
  const [initialTimestamp] = useState(query.dataUpdatedAt);
  const [sawPending, setSawPending] = useState(query.isPending);
  if (query.isPending && !sawPending) setSawPending(true);
  const [hasVerifiedReview, setHasVerifiedReview] = useState(false);
  const matching =
    query.isSuccess && query.error === null
      ? matchTimelineTaskDraftReview(query.data, props.environmentId, props.row, props.reference)
      : null;
  const fresh =
    matching !== null &&
    !query.isPending &&
    (sawPending || query.dataUpdatedAt !== initialTimestamp);
  if (fresh && !hasVerifiedReview) setHasVerifiedReview(true);
  if (!matching && hasVerifiedReview) setHasVerifiedReview(false);
  const review = matching && (fresh || hasVerifiedReview) ? matching : null;
  const refreshing = query.isPending || invalidated;
  const command = useAtomCommand(workspaceCollaboration.decideDraftTaskReview, {
    reportFailure: false,
  });
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const decide = async (decision: "apply" | "reject") => {
    if (
      !review ||
      review.receipt ||
      !props.canDecide ||
      refreshing ||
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
    return refreshing ||
      (!query.error && !query.isSuccess) ||
      (matching !== null && !hasVerifiedReview) ? (
      <p role="status">
        <T>Loading review…</T>
      </p>
    ) : (
      <div className="grid gap-2">
        <p role="status">
          <T>Review preview unavailable.</T>
        </p>
        <Button variant="secondary" size="xs" onClick={query.refresh}>
          <T>Refresh review</T>
        </Button>
      </div>
    );
  return (
    <TaskDraftProposalReview
      review={review}
      refresh={{ pending: refreshing, onRefresh: query.refresh }}
      decision={
        props.canDecide && review.receipt === null
          ? {
              pending: pending || refreshing,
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
