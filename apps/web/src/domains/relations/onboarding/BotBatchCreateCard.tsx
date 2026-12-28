import { selectBotBatchCreateCardView } from "@exodus/client-runtime/bot";
import type { BotBatchCreateResultCard, TimelineBotBatchResultCard } from "@exodus/contracts/bot";
import * as Cause from "effect/Cause";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { cn } from "~/ui/cn";
import { Spinner } from "~/ui/layout/spinner";
import { Button } from "~/ui/primitives/button";
import {
  type BotBatchCreateCardProps,
  buildRetryFailedBatchEnvelope,
  type ConnectedBotBatchCreateCardProps,
} from "./onboardingTypes";
import "./onboarding.css";

export { buildRetryFailedBatchEnvelope };

function renderStatusLabel(status: BotBatchCreateResultCard["status"]) {
  switch (status) {
    case "succeeded":
      return (
        <span data-slot="batch-create-status-pill" data-status="succeeded">
          <span data-slot="batch-create-status-dot" aria-hidden="true" />
          <T>Succeeded</T>
        </span>
      );
    case "partial_failure":
      return (
        <span data-slot="batch-create-status-pill" data-status="partial_failure">
          <span data-slot="batch-create-status-dot" aria-hidden="true" />
          <T>Partial failure</T>
        </span>
      );
    case "failed":
      return (
        <span data-slot="batch-create-status-pill" data-status="failed">
          <span data-slot="batch-create-status-dot" aria-hidden="true" />
          <T>Failed</T>
        </span>
      );
  }
}

export function BotBatchCreateCard({
  card,
  retrying = false,
  error = null,
  updatedFailedItems,
  onRetryFailed,
  canOpenBot,
  onOpenBot,
  requestIdFactory = newExodusRequestId,
  className,
}: BotBatchCreateCardProps) {
  const view = selectBotBatchCreateCardView(card);
  const showRetryButton = view.canRetryFailed && view.failedCount > 0;
  const requiresDetails = view.failedItems.some((item) => item.error.code === "invalid_input");

  return (
    <section
      aria-busy={retrying ? "true" : undefined}
      className={cn(className)}
      data-slot="batch-create-card"
      data-status={view.status}
    >
      <header data-slot="batch-create-card-header">
        <div data-slot="batch-create-card-summary">
          <h3 data-slot="batch-create-card-title">
            <T>Bot creation results</T>
          </h3>
          <p data-slot="batch-create-card-counts" data-ex-tabular="">
            <T>
              <Var>{view.succeededCount}</Var> succeeded · <Var>{view.failedCount}</Var> failed
            </T>
          </p>
        </div>
        {renderStatusLabel(view.status)}
      </header>

      {view.succeededItems.length > 0 ? (
        <div data-slot="batch-create-section" data-kind="succeeded">
          <h4 data-slot="batch-create-section-label">
            <T>
              Created (<Var>{view.succeededItems.length}</Var>)
            </T>
          </h4>
          <ul data-slot="batch-create-list">
            {view.succeededItems.map((item) => (
              <li
                key={item.itemKey}
                data-slot="batch-create-row"
                data-status="succeeded"
                data-item-key={item.itemKey}
              >
                <div data-slot="batch-create-row-main">
                  <span data-slot="batch-create-row-dot" aria-hidden="true" />
                  <NeighborAvatar
                    surface="picker"
                    avatar={item.bot.avatar}
                    name={item.name}
                    size={24}
                  />
                  <span data-slot="batch-create-row-name">{item.name}</span>
                  {item.reusedExisting ? (
                    <span data-slot="batch-create-row-meta">
                      <T>Existing</T>
                    </span>
                  ) : null}
                </div>
                {onOpenBot && (canOpenBot?.(item.botId) ?? true) ? (
                  <Button
                    type="button"
                    size="compact"
                    variant="ghost-muted"
                    onClick={() => onOpenBot(item.botId)}
                  >
                    <T>Open</T>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {view.failedItems.length > 0 ? (
        <div data-slot="batch-create-section" data-kind="failed">
          <h4 data-slot="batch-create-section-label">
            <T>
              Failed (<Var>{view.failedItems.length}</Var>)
            </T>
          </h4>
          <ul data-slot="batch-create-list">
            {view.failedItems.map((item) => (
              <li
                key={item.itemKey}
                data-slot="batch-create-row"
                data-status="failed"
                data-item-key={item.itemKey}
              >
                <div data-slot="batch-create-row-main">
                  <span data-slot="batch-create-row-dot" aria-hidden="true" />
                  <div data-slot="batch-create-row-copy">
                    <span data-slot="batch-create-row-name">
                      {item.name.trim().length > 0 ? item.name : item.itemKey}
                    </span>
                    <span data-slot="batch-create-row-error">{item.error.message}</span>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? (
        <div role="alert" data-slot="batch-create-error">
          <span>{error}</span>
        </div>
      ) : null}

      {requiresDetails ? (
        <p data-slot="batch-create-correction-guide">
          <T>Tell this Bot the missing details in chat before retrying those items.</T>
        </p>
      ) : null}

      {showRetryButton ? (
        <footer data-slot="batch-create-card-footer">
          <Button
            type="button"
            size="compact"
            variant="default"
            disabled={retrying || !onRetryFailed}
            onClick={() => {
              if (!onRetryFailed) return;
              onRetryFailed(
                buildRetryFailedBatchEnvelope(card, requestIdFactory(), updatedFailedItems),
              );
            }}
          >
            {retrying ? (
              <>
                <Spinner size="xs" />
                <T>Retrying failed items…</T>
              </>
            ) : (
              <T>Retry failed items</T>
            )}
          </Button>
        </footer>
      ) : null}
    </section>
  );
}

type RetryBatchOutcome =
  | { readonly ok: true; readonly card: BotBatchCreateResultCard }
  | { readonly ok: false; readonly error: string };

async function runRetryFailedBatch(input: {
  readonly dispatchCommand: ReturnType<typeof useExodusDispatchCommand>;
  readonly environmentId: NonNullable<ReturnType<typeof usePrimaryEnvironmentId>>;
  readonly envelope: Parameters<NonNullable<BotBatchCreateCardProps["onRetryFailed"]>>[0];
  readonly gt: ReturnType<typeof useGT>;
}): Promise<RetryBatchOutcome> {
  try {
    const result = await input.dispatchCommand(input.environmentId, input.envelope);
    if (result._tag === "Failure") {
      const squashed = Cause.squash(result.cause);
      return {
        ok: false,
        error:
          squashed instanceof Error && squashed.message.trim().length > 0
            ? squashed.message
            : input.gt("Could not retry failed items."),
      };
    }
    if (result.value.command !== "bot.batchRetryFailed") {
      return { ok: false, error: input.gt("Unexpected command receipt received.") };
    }
    if (result.value.outcome.kind === "error") {
      return { ok: false, error: input.gt("Could not retry failed items.") };
    }
    return { ok: true, card: result.value.outcome.value };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error && error.message.trim().length > 0
          ? error.message
          : input.gt("Could not retry failed items."),
    };
  }
}

export function ConnectedBotBatchCreateCard({
  card,
  environmentId,
  updatedFailedItems,
  canOpenBot,
  onOpenBot,
  onCardUpdated,
  className,
}: ConnectedBotBatchCreateCardProps) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId === undefined ? primaryEnvironmentId : environmentId;
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latestResult, setLatestResult] = useState<{
    readonly previous: TimelineBotBatchResultCard;
    readonly result: BotBatchCreateResultCard;
  } | null>(null);
  // A newer authoritative timeline refresh supersedes the immediate command response.
  const displayedCard = latestResult?.previous === card ? latestResult.result : card;

  const handleRetryFailed = async (
    envelope: Parameters<NonNullable<BotBatchCreateCardProps["onRetryFailed"]>>[0],
  ) => {
    if (targetEnvironmentId === null) {
      setError(gt("Host environment is not connected."));
      return;
    }
    setRetrying(true);
    setError(null);
    const outcome = await runRetryFailedBatch({
      dispatchCommand,
      environmentId: targetEnvironmentId,
      envelope,
      gt,
    });
    setRetrying(false);
    if (!outcome.ok) {
      setError(outcome.error);
      return;
    }
    setLatestResult({ previous: card, result: outcome.card });
    onCardUpdated?.(outcome.card);
  };

  return (
    <BotBatchCreateCard
      card={displayedCard}
      retrying={retrying}
      error={error}
      updatedFailedItems={updatedFailedItems}
      onRetryFailed={(envelope) => void handleRetryFailed(envelope)}
      canOpenBot={canOpenBot}
      onOpenBot={onOpenBot}
      requestIdFactory={newExodusRequestId}
      className={className}
    />
  );
}
