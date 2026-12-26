import { useGT, useLocale } from "gt-react";

import { Button } from "~/ui/primitives/button";

export function ComposerSendRecovery({
  onRetry,
  onDismiss,
}: {
  readonly onRetry: (() => void) | undefined;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  return (
    <div data-slot="composer-send-recovery" className="flex flex-wrap items-center gap-2">
      <span>
        {zh
          ? gt("原消息可能已经发出，另发可能重复。")
          : gt("The original message may already have been sent. A new message may duplicate it.")}
      </span>
      <Button size="xs" variant="ghost" disabled={onRetry === undefined} onClick={onRetry}>
        {zh ? gt("核对并重试原消息") : gt("Check and retry original message")}
      </Button>
      <Button size="xs" variant="ghost" onClick={onDismiss}>
        {zh ? gt("编辑后另发一条") : gt("Edit as a new message")}
      </Button>
    </div>
  );
}
