import type { WorkItemId } from "@exodus/contracts/protocol/identity";
import { T, Var, useGT } from "gt-react";

import { WorkerAvatar } from "~/ui/brand/WorkerAvatar";
import { Clock, Cpu } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";

import { WorkerStatus } from "../worker/WorkerDelegationCard";
import type { ProjectedWorkerDelegation } from "../worker/connected/workerProjection";

function BackgroundWorkRowCard({
  item,
  onInspect,
  onBringIntoConversation,
  onCancel,
  onRetry,
}: {
  readonly item: ProjectedWorkerDelegation;
  readonly onInspect: () => void;
  readonly onBringIntoConversation: () => void;
  readonly onCancel?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
}) {
  const gt = useGT();
  const distinctResponsible = item.dispatchedByName !== item.responsibleBotName;

  return (
    <li
      data-slot="background-work-row"
      data-status={item.status}
      data-new-outcome={item.hasNewOutcome ? "true" : undefined}
    >
      <div data-slot="background-work-row-top">
        <div data-slot="background-work-row-identity">
          <WorkerAvatar
            size="sm"
            shape="circle"
            running={item.status === "running"}
            responsibleBotName={item.responsibleBotName}
            {...(item.responsibleBotPortraitSrc
              ? { responsibleBotPortraitSrc: item.responsibleBotPortraitSrc }
              : {})}
          />
          <div data-slot="background-work-row-copy">
            <button
              type="button"
              data-slot="background-work-row-open"
              aria-label={gt("Open Worker: {title}", { title: item.row.title })}
              onClick={onInspect}
            >
              {item.row.title}
            </button>
            <div data-slot="background-work-row-meta">
              <span>
                {distinctResponsible ? (
                  <T>
                    Dispatched by <Var>{item.dispatchedByName}</Var> · Responsible:{" "}
                    <Var>{item.responsibleBotName}</Var>
                  </T>
                ) : (
                  <T>
                    Dispatched by <Var>{item.dispatchedByName}</Var>
                  </T>
                )}
              </span>
              {item.elapsedLabel && <span>{item.elapsedLabel}</span>}
            </div>
          </div>
        </div>
        <div data-slot="background-work-row-badges">
          {item.hasNewOutcome && (
            <Badge variant="info" size="sm" data-slot="background-work-new-outcome">
              <T>New outcome</T>
            </Badge>
          )}
          <WorkerStatus status={item.status} />
        </div>
      </div>

      {item.status === "unknown" && (
        <p data-slot="background-work-notice" data-tone="info" data-notice="unknown-outcome">
          <Clock size={14} aria-hidden="true" />
          <span>
            <T>Verifying outcome...</T>
          </span>
        </p>
      )}

      {item.waitingResourceNotice && (
        <p data-slot="background-work-notice" data-tone="warning" data-notice="waiting-resource">
          <Cpu size={14} aria-hidden="true" />
          <span>{item.waitingResourceNotice}</span>
        </p>
      )}

      <div data-slot="background-work-row-actions">
        <Button size="compact" variant="ghost-muted" onClick={onInspect}>
          <T>Inspect Worker</T>
        </Button>
        {item.status === "completed" && (
          <Button size="compact" variant="outline" onClick={onBringIntoConversation}>
            <T>Bring into conversation</T>
          </Button>
        )}
        {item.canCancel && onCancel && (
          <Button size="compact" variant="outline" onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        )}
        {item.canRetry && item.status !== "unknown" && onRetry && (
          <Button size="compact" variant="outline" onClick={onRetry}>
            <T>Retry</T>
          </Button>
        )}
      </div>
    </li>
  );
}

export function BackgroundWorkSection({
  sectionKey,
  title,
  items,
  onInspect,
  onBringIntoConversation,
  onCancel,
  onRetry,
}: {
  readonly sectionKey: "needs-you" | "running" | "completed";
  readonly title: string;
  readonly items: ReadonlyArray<ProjectedWorkerDelegation>;
  readonly onInspect: (workItemId: WorkItemId) => void;
  readonly onBringIntoConversation: (item: ProjectedWorkerDelegation) => void;
  readonly onCancel?: ((item: ProjectedWorkerDelegation) => void) | undefined;
  readonly onRetry?: ((item: ProjectedWorkerDelegation) => void) | undefined;
}) {
  if (items.length === 0) return null;
  return (
    <section data-slot="background-work-section" data-section={sectionKey}>
      <div data-slot="background-work-section-header">
        <h3 data-slot="background-work-section-title">{title}</h3>
        <Badge variant="secondary" size="sm">
          {items.length}
        </Badge>
      </div>
      <ul data-slot="background-work-list" role="list">
        {items.map((item) => (
          <BackgroundWorkRowCard
            key={item.id}
            item={item}
            onInspect={() => onInspect(item.id)}
            onBringIntoConversation={() => onBringIntoConversation(item)}
            onCancel={onCancel ? () => onCancel(item) : undefined}
            onRetry={onRetry ? () => onRetry(item) : undefined}
          />
        ))}
      </ul>
    </section>
  );
}
