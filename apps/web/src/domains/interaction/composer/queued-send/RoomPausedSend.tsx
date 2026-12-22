import type { BotId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";

import { Pause } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";
import { QueuePauseLabel } from "../../queue/PausedQueueBar";
import type { RoomRecipientChoice, RoomRecipientQueue } from "../composerTypes";

// No native queue operation is performed by these controls. The user's choices accompany
// a single room.sendMessage, so cancel/close never resumes or clears somebody else's work.
export function RoomPausedSend({
  queues,
  botLabel,
  onSubmit,
  onCancel,
}: {
  readonly queues: readonly RoomRecipientQueue[];
  readonly botLabel: (id: BotId) => string;
  readonly onSubmit: (choices: readonly RoomRecipientChoice[]) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const baseId = useId();
  const [choices, setChoices] = useState<ReadonlyMap<BotId, RoomRecipientChoice>>(new Map());
  const [openBotId, setOpenBotId] = useState<BotId | null>(null);
  const firstChoice = useRef<HTMLButtonElement>(null);
  const resumeLabel = gt("Resume");
  const clearLabel = gt("Clear", { $context: "clear paused queue" });
  const optionItems = [
    { value: "resume_then_send", label: resumeLabel },
    { value: "clear_and_send", label: clearLabel },
  ];
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focus the mounted selector so paused sends are usable by keyboard
  useEffect(() => {
    firstChoice.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      data-slot="queue-status"
      role="group"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || openBotId !== null) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
      aria-label={queues.map(({ botId }) => botLabel(botId)).join(" · ")}
    >
      {queues.map(({ botId, bindingId, queueState: { pausedQueue } }, index) => {
        const labelId = `${baseId}-${index}`;
        const selectedKind = choices.get(botId)?.kind ?? null;
        const selectedLabel =
          selectedKind === "resume_then_send"
            ? resumeLabel
            : selectedKind === "clear_and_send"
              ? clearLabel
              : null;
        return (
          <div data-slot="queue-status-line" key={botId}>
            <Pause aria-hidden />
            <span id={labelId}>
              {botLabel(botId)} · <QueuePauseLabel count={pausedQueue.heldCount} />
            </span>
            <Select
              value={selectedKind}
              items={optionItems}
              onOpenChange={(open) =>
                setOpenBotId((current) => (open ? botId : current === botId ? null : current))
              }
              onValueChange={(kind) => {
                if (bindingId === null) return;
                if (kind !== "resume_then_send" && kind !== "clear_and_send") return;
                setChoices((previous) =>
                  new Map(previous).set(botId, {
                    botId,
                    bindingId,
                    kind,
                    expectedPauseVersion: pausedQueue.pauseVersion,
                  }),
                );
              }}
            >
              <SelectTrigger
                ref={index === 0 ? firstChoice : undefined}
                size="xs"
                aria-labelledby={labelId}
              >
                <SelectValue placeholder="…">{selectedLabel}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                <SelectItem value="resume_then_send">{resumeLabel}</SelectItem>
                <SelectItem value="clear_and_send">{clearLabel}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        );
      })}
      <div data-slot="queue-status-actions">
        <Button
          type="button"
          size="xs"
          disabled={choices.size !== queues.length}
          onClick={() => onSubmit([...choices.values()])}
        >
          {gt("Send")}
        </Button>
        <Button type="button" size="xs" variant="ghost-muted" onClick={onCancel}>
          {gt("Cancel")}
        </Button>
      </div>
    </div>
  );
}
