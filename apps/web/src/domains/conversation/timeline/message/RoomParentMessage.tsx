import { createTimelineCommands } from "@exodus/client-runtime/conversation/timeline";
import type { MessageId } from "@exodus/contracts/conversation";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { useGT, useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/rpc/atomHooks";
import { InlineButton } from "~/ui/primitives/button";
import { roomTimelineMessageKey } from "../../history/historyNavigationSignals";
import type { TimelineAnchorTarget } from "../timelineState";

const { readRoomHistory } = createTimelineCommands(connectionAtomRuntime);

export function RoomParentMessage({
  environmentId,
  roomId,
  messageId,
  visible,
  onOpenAnchor,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly visible: boolean;
  readonly onOpenAnchor: (target: TimelineAnchorTarget) => void;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const read = useAtomCommand(readRoomHistory, { reportFailure: false });
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "missing" | "deleted" | "error">(
    "idle",
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Release the active query when the timeline parks or this keyed message unmounts.
  useEffect(() => {
    if (!visible) return;
    return () => pending.current?.abort();
  }, [visible]);

  async function locate() {
    if (!environmentId || !visible || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("loading");
    const findParent = async () => {
      const result = await read(
        {
          environmentId,
          input: { roomId, messageId, beforeCount: 0, afterCount: 0, includeDeleted: true },
        },
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (result._tag === "Failure") {
        setStatus("error");
        return;
      }
      const parent = result.value.messages.find(
        (message) => message.roomId === roomId && message.messageId === messageId,
      );
      if (!parent || parent.publicationStatus === "deleted") {
        setStatus(parent ? "deleted" : "missing");
        return;
      }
      setStatus("idle");
      onOpenAnchor({ roomMessageKey: roomTimelineMessageKey(roomId, parent.seq) });
    };
    await findParent().catch(() => {
      if (!controller.signal.aborted) setStatus("error");
    });
    if (pending.current === controller) {
      pending.current = null;
      if (controller.signal.aborted) setStatus("idle");
    }
  }

  const reason =
    environmentId === null
      ? zh
        ? gt("未连接，无法定位原消息")
        : gt("Connect to locate the parent message")
      : status === "missing"
        ? zh
          ? gt("原消息不可用或已不可见")
          : gt("Parent message is unavailable or no longer visible")
        : status === "deleted"
          ? zh
            ? gt("原消息已删除")
            : gt("Parent message was deleted")
          : status === "error"
            ? zh
              ? gt("读取原消息失败，请重试")
              : gt("Could not read the parent message. Try again")
            : null;
  return (
    <div data-slot="conversation-timeline-parent" className="flex flex-wrap items-center gap-2">
      <InlineButton
        tone="muted"
        disabled={!visible || environmentId === null || status === "loading"}
        onClick={() => void locate()}
      >
        {status === "loading"
          ? zh
            ? gt("正在定位原消息…")
            : gt("Locating parent message…")
          : zh
            ? gt("查看所回复的原消息")
            : gt("View parent message")}
      </InlineButton>
      {reason && <span role="status">{reason}</span>}
    </div>
  );
}
