import { makeSegmentRestoreEnvelope } from "@exodus/client-runtime/conversation";
import type { BindingId } from "@exodus/contracts/protocol/identity";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { dispatchSegmentEnvelope } from "../header/headerController";
import type { ConversationTimelineContentProps } from "../timeline/conversationTimelineTypes";

export function useTimelineSegmentRestore({
  visible,
  source,
  dispatch,
  requestId,
}: Pick<ConversationTimelineContentProps, "visible" | "source" | "dispatch" | "requestId">) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const main =
    visible && source.kind === "native" && source.isMainConversation
      ? source.writableMain
      : undefined;
  const [restoring, setRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<{
    pointer: NonNullable<typeof main>;
    stale: boolean;
    error: string | null;
  } | null>(null);
  const currentResult =
    main &&
    restoreResult?.pointer.bindingId === main.bindingId &&
    restoreResult.pointer.version === main.version
      ? restoreResult
      : null;
  const restoreSegment = useStableCallback(async (current: BindingId, destination: BindingId) => {
    if (restoring || currentResult?.stale || !main || main.bindingId !== current) return;
    setRestoring(true);
    setRestoreResult(null);
    const outcome = await dispatchSegmentEnvelope(
      dispatch,
      makeSegmentRestoreEnvelope({
        requestId: requestId(),
        botId: main.botId,
        bindingId: destination,
        expectedVersion: main.version,
      }),
      gt("Segment action failed. Try again."),
    );
    setRestoring(false);
    // A receipt can arrive before or after the new pointer projection.
    let error: string | null = null;
    if (outcome.kind === "error" && outcome.errorTag === "permission_denied") {
      error = zh
        ? gt("无法切换执行段，请检查工作位置锁定和项目权限。")
        : gt("Cannot switch segments. Check the work location lock and project access.");
    } else if (outcome.kind === "error") {
      error = outcome.message;
    } else if (outcome.kind === "grantRequired" || outcome.kind === "grantPending") {
      error = gt("Requires project access");
    } else if (outcome.kind !== "switched") {
      error = gt("Received an unexpected segment response. Try again.");
    }
    setRestoreResult({
      pointer: main,
      stale:
        outcome.kind === "switched" ||
        (outcome.kind === "error" && outcome.errorTag === "version_conflict"),
      error,
    });
  });

  return {
    error: currentResult?.error,
    dismiss: () => currentResult && setRestoreResult({ ...currentResult, error: null }),
    writableBindingId: restoring || currentResult?.stale ? undefined : main?.bindingId,
    restoreSegment,
  };
}
