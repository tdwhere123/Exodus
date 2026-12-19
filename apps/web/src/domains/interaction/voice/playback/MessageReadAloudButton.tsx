import { T } from "gt-react";
import { useLayoutEffect, useState } from "react";

import { randomUUID } from "~/host/identity/clientIds";
import { Play, Square } from "~/ui/icons";
import { InlineButton } from "~/ui/primitives/button";

import type { VoiceRunStop } from "../session/voiceRunStop";
import {
  createMessageReadAloud,
  type ReadAloudSource,
  type ReadAloudState,
} from "./messageReadAloud";

export function MessageReadAloudButton({
  source,
  visible,
  runStop,
}: {
  readonly runStop?: VoiceRunStop | undefined;
  readonly source: ReadAloudSource;
  readonly visible: boolean;
}) {
  const [state, setState] = useState<ReadAloudState>("idle");
  const [playback] = useState(() => createMessageReadAloud(setState));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keep the physical speaker bound to the currently displayed source and Run.
  useLayoutEffect(() => {
    playback.retainOwner(visible ? source : null, runStop);
  }, [playback, visible, source, runStop]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- release the physical speaker when its button unmounts.
  useLayoutEffect(() => playback.stop, [playback]);

  const active = state === "preparing" || state === "playing";
  if (!visible) return null;
  return (
    <div className="flex items-center gap-2 text-(length:--ex-text-caption)">
      <InlineButton
        data-slot="message-read-aloud"
        tone="muted"
        onClick={() =>
          active ? playback.stop() : void playback.start(randomUUID(), source, runStop)
        }
      >
        {active ? <Square size={12} aria-hidden /> : <Play size={12} aria-hidden />}
        {active ? <T>Stop reading</T> : <T>Read aloud</T>}
      </InlineButton>
      {state === "failed" ? (
        <span role="status" className="text-(color:--ex-text-muted)">
          <T>Could not read this message aloud.</T>
        </span>
      ) : null}
    </div>
  );
}
