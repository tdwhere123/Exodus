import type { RunId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { type ReactNode, useId, useState } from "react";

import { ArrowDown, ArrowUp, Paperclip, Queue } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";

import { QueueActionFeedback, type QueueDisclosure } from "./PausedQueueBar";
import {
  canEditQueuedItem,
  canPromoteQueuedItemToSteer,
  isQueueStateAuthoritative,
  type cancelQueuedItem,
  type editQueuedItem,
  type promoteQueuedItemToSteer,
} from "./queueController";
import type {
  ConversationQueueState,
  QueuedConversationItem,
  QueueReceiptOutcome,
  QueueReorderTarget,
} from "./queueTypes";
import "./queue.css";

interface QueuedItemsDrawerProps {
  readonly state: ConversationQueueState;
  readonly renderPause?: ((disclosure?: QueueDisclosure) => ReactNode) | undefined;
  readonly openQuestionCount: number | null;
  readonly pendingRunIds?: ReadonlySet<RunId>;
  readonly failures?: ReadonlyMap<RunId, Exclude<QueueReceiptOutcome, { kind: "success" }>>;
  readonly onEdit: (target: Parameters<typeof editQueuedItem>[2]) => void;
  readonly onCancel: (target: Parameters<typeof cancelQueuedItem>[2]) => void;
  readonly onPromoteToSteer: (target: Parameters<typeof promoteQueuedItemToSteer>[2]) => void;
  readonly onReorder?: ((target: QueueReorderTarget) => void) | undefined;
  readonly defaultExpanded?: boolean | undefined;
}

function QueuedItemRow({
  drawer,
  item,
  index,
  totalCount,
}: {
  readonly drawer: QueuedItemsDrawerProps;
  readonly item: QueuedConversationItem;
  readonly index: number;
  readonly totalCount: number;
}) {
  const gt = useGT();
  const textId = useId();
  const blockId = useId();
  const [editText, setEditText] = useState<string | null>(null);
  const { state, openQuestionCount } = drawer;
  const activeRun = state.activeRun;
  const editable = canEditQueuedItem(item, openQuestionCount);
  const supported =
    state.scope.kind === "main" ||
    state.scope.kind === "fork" ||
    state.scope.kind === "room_member";
  const failure = drawer.failures?.get(item.runId);
  const pending = drawer.pendingRunIds?.has(item.runId);
  const busy = pending || failure?.kind === "unknown";
  const target = { runId: item.runId, expectedRevision: item.revision };
  const canSteer = activeRun !== null && canPromoteQueuedItemToSteer(item, state);
  const showReorder = totalCount > 1 && drawer.onReorder !== undefined;
  const blockReason = editable.allowed ? null : editable.reason === "structured_output_schema" ? (
    <T>This queued message has a structured output schema.</T>
  ) : editable.reason === "open_question" ? (
    <T>Answer the question to edit queued messages.</T>
  ) : editable.reason === "open_question_unknown" ? (
    <T>Waiting for thread state before editing queued messages.</T>
  ) : editable.reason === "no_editable_text" ? (
    <T>Only plain-text messages can be edited before they start.</T>
  ) : null;

  return (
    <li aria-busy={pending}>
      <ComposerBanner.Row layout="wrap-actions">
        <ComposerBanner.Icon>
          <ComposerBanner.Dot />
        </ComposerBanner.Icon>
        <ComposerBanner.Content>
          <span id={textId} className="min-w-0">
            {item.text}
          </span>
          {item.attachmentsCount > 0 && (
            <span
              data-slot="conversation-queue-detail"
              aria-label={gt("Attachments: {count}", { count: item.attachmentsCount })}
            >
              <Paperclip aria-hidden className="size-3.5" />
              {item.attachmentsCount}
            </span>
          )}
        </ComposerBanner.Content>
        {supported && editText === null && (
          <ComposerBanner.Actions>
            {showReorder && (
              <>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  data-slot="queue-reorder-up"
                  aria-label={gt("Move queued item up")}
                  aria-describedby={textId}
                  disabled={busy || index === 0}
                  onClick={() => drawer.onReorder?.({ ...target, direction: "up" })}
                >
                  <ArrowUp size={13} aria-hidden />
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  data-slot="queue-reorder-down"
                  aria-label={gt("Move queued item down")}
                  aria-describedby={textId}
                  disabled={busy || index >= totalCount - 1}
                  onClick={() => drawer.onReorder?.({ ...target, direction: "down" })}
                >
                  <ArrowDown size={13} aria-hidden />
                </Button>
              </>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={busy || !editable.allowed}
              aria-describedby={blockReason ? blockId : textId}
              onClick={() => setEditText(item.text)}
            >
              <T>Edit</T>
            </Button>
            {canSteer && (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                aria-describedby={textId}
                onClick={() => drawer.onPromoteToSteer({ ...target, targetRunId: activeRun.runId })}
              >
                <T>Steer</T>
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost-destructive"
              disabled={busy}
              aria-describedby={textId}
              onClick={() => drawer.onCancel(target)}
            >
              <T>Cancel queued item</T>
            </Button>
          </ComposerBanner.Actions>
        )}
      </ComposerBanner.Row>
      <ComposerBanner.Body>
        {supported && blockReason && (
          <p id={blockId} data-slot="conversation-queue-detail">
            {blockReason}
          </p>
        )}
        {supported && editText !== null && (
          <div className="grid gap-1">
            <Textarea
              aria-label={gt("Edit queued message")}
              rows={2}
              size="sm"
              value={editText}
              disabled={busy || !editable.allowed}
              onChange={(event) => setEditText(event.target.value)}
            />
            <div className="flex flex-wrap justify-end gap-1">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => setEditText(null)}
              >
                <T>Discard edit</T>
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={
                  busy ||
                  !editable.allowed ||
                  editText.trim() === "" ||
                  editText.trim() === item.text.trim()
                }
                onClick={() => drawer.onEdit({ ...target, text: editText, openQuestionCount })}
              >
                <T>Save edit</T>
              </Button>
            </div>
          </div>
        )}
        <QueueActionFeedback failure={failure} />
      </ComposerBanner.Body>
    </li>
  );
}

export function QueuedItemsDrawer(props: QueuedItemsDrawerProps) {
  return <QueueDrawerContent key={JSON.stringify(props.state.scope)} {...props} />;
}

function QueueDrawerContent(props: QueuedItemsDrawerProps) {
  const gt = useGT();
  const listId = useId();
  const [expanded, setExpanded] = useState(props.defaultExpanded ?? false);
  const items = isQueueStateAuthoritative(props.state)
    ? props.state.queuedItems.filter((item) => item.status === "queued")
    : [];
  if (items.length === 0) return props.renderPause?.() ?? null;

  const collapsible = items.length > 1;
  const toggle = () => setExpanded((open) => !open);
  return (
    <>
      <div data-slot="queue-status" id={props.renderPause ? listId : undefined}>
        {!props.renderPause && collapsible && (
          <ComposerBanner.Row
            render={<button type="button" />}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={toggle}
          >
            <ComposerBanner.Icon>
              <Queue />
            </ComposerBanner.Icon>
            <ComposerBanner.Content>
              {gt("Queued messages ({count})", { count: items.length })}
              <ComposerBanner.ToggleIcon expanded={expanded} />
            </ComposerBanner.Content>
          </ComposerBanner.Row>
        )}
        <RevealDisclosure
          {...(props.renderPause ? {} : { id: listId })}
          open={!collapsible || expanded}
        >
          <ComposerBanner.Scroll>
            <ComposerBanner.Children render={<ul />} aria-label={gt("Queued messages")}>
              {items.map((item, index) => (
                <QueuedItemRow
                  key={`${item.runId}:${item.revision}`}
                  drawer={props}
                  item={item}
                  index={index}
                  totalCount={items.length}
                />
              ))}
            </ComposerBanner.Children>
          </ComposerBanner.Scroll>
        </RevealDisclosure>
      </div>
      {props.renderPause?.(collapsible ? { listId, expanded, toggle } : undefined)}
    </>
  );
}
