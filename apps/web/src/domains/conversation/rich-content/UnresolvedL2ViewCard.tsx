import { useEffect, useEffectEvent } from "react";
import { T, useGT } from "gt-react";
import { Info } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

export type ConversationRichViewsStatus = "unbound" | "loading" | "ready" | "error";
type UnresolvedL2ReplayStatus = "loading" | "error" | "unavailable";

export interface RequestViewReplayOptions {
  readonly force?: boolean | undefined;
}

export function UnresolvedL2ViewCard({
  viewId,
  status,
  isReplaying,
  isFailed,
  onRequestViewReplay,
}: {
  readonly viewId: string;
  readonly status: ConversationRichViewsStatus;
  readonly isReplaying: boolean;
  readonly isFailed: boolean;
  readonly onRequestViewReplay?:
    | ((viewId: string, options?: RequestViewReplayOptions) => void)
    | undefined;
}) {
  const gt = useGT();
  const requestReplay = useEffectEvent((targetViewId: string) => {
    onRequestViewReplay?.(targetViewId);
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- triggers a single bounded host replay lookup for a newly observed L2 viewId
  useEffect(() => {
    if (status === "loading" || status === "unbound") return;
    requestReplay(viewId);
  }, [status, viewId]);

  const effectiveStatus: UnresolvedL2ReplayStatus =
    isReplaying || status === "loading"
      ? "loading"
      : isFailed || status === "error"
        ? "error"
        : "unavailable";
  const label =
    status === "unbound"
      ? gt("Select a conversation to load this view")
      : effectiveStatus === "loading"
        ? gt("Loading interactive view")
        : effectiveStatus === "error"
          ? gt("Could not load interactive view")
          : gt("Interactive view unavailable");
  return (
    <div
      data-slot="rich-view-pending"
      data-view-id={viewId}
      data-view-replay-status={effectiveStatus}
      data-tone={effectiveStatus === "error" ? "error" : undefined}
      role={effectiveStatus === "error" ? "alert" : "status"}
      aria-label={label}
    >
      <div data-slot="rich-fallback-main">
        <Info size={15} weight="regular" aria-hidden="true" data-slot="rich-fallback-icon" />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">{label}</p>
          <p data-slot="rich-fallback-detail">
            {status === "unbound" ? (
              <T>No conversation is selected.</T>
            ) : effectiveStatus === "loading" ? (
              <T>Waiting for verified view replay from the server…</T>
            ) : effectiveStatus === "error" ? (
              <T>Could not verify this interactive view with the server.</T>
            ) : (
              <T>This interactive view is not available in persisted replay.</T>
            )}
          </p>
        </div>
        {effectiveStatus === "error" && onRequestViewReplay !== undefined ? (
          <Button
            size="compact"
            variant="secondary"
            onClick={() => onRequestViewReplay(viewId, { force: true })}
          >
            <T>Retry</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function RichReceiptRefreshErrorCard({
  retrying,
  onRetry,
}: {
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div data-slot="rich-receipt-refresh-error" data-tone="error" role="alert">
      <div data-slot="rich-fallback-main">
        <Info size={15} weight="regular" aria-hidden="true" data-slot="rich-fallback-icon" />
        <div data-slot="rich-fallback-copy">
          <p data-slot="rich-fallback-title">
            <T>Could not refresh action status</T>
          </p>
          <p data-slot="rich-fallback-detail">
            <T>Temporary refresh failure. Retry to check the latest action status.</T>
          </p>
        </div>
        <Button size="compact" variant="secondary" disabled={retrying} onClick={onRetry}>
          <T>Retry</T>
        </Button>
      </div>
    </div>
  );
}
