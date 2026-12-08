import type { BotId } from "@exodus/contracts/protocol/identity";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/ui/primitives/button";
import { ComposerBanner } from "~/ui/surfaces/ComposerBanner";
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
  const [choices, setChoices] = useState<ReadonlyMap<BotId, RoomRecipientChoice>>(new Map());
  const firstChoice = useRef<HTMLSelectElement>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- focus the mounted selector so paused sends are usable by keyboard
  useEffect(() => {
    firstChoice.current?.focus({ preventScroll: true });
  }, []);
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root
        variant="warning"
        role="group"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }}
        aria-label={queues.map(({ botId }) => botLabel(botId)).join(" · ")}
      >
        {queues.map(({ botId, bindingId, queueState: { pausedQueue } }, index) => (
          <ComposerBanner.Row key={botId} layout="wrap-actions">
            <ComposerBanner.Content>
              <label>
                <span>
                  {botLabel(botId)} ·{" "}
                  {gt("Stopped · {count} queued paused", { count: pausedQueue.heldCount })}
                </span>
                <select
                  ref={index === 0 ? firstChoice : undefined}
                  value={choices.get(botId)?.kind ?? ""}
                  onChange={(event) => {
                    if (bindingId === null) return;
                    const kind = event.currentTarget.value;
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
                  <option value="" disabled>
                    …
                  </option>
                  <option value="resume_then_send">{gt("Resume")}</option>
                  <option value="clear_and_send">{gt("Clear")}</option>
                </select>
              </label>
            </ComposerBanner.Content>
          </ComposerBanner.Row>
        ))}
        <ComposerBanner.Actions>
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
        </ComposerBanner.Actions>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
