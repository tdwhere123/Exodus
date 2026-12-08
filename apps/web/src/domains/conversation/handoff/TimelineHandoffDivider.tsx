import { T, useGT } from "gt-react";
import { useCallback, useState } from "react";
import type { AnchorId } from "@exodus/contracts/protocol/identity";
import type { TimelineHandoffDetails } from "@exodus/contracts/conversation";

import { ProviderMark, resolveProviderMarkId } from "~/ui/brand/ProviderMark";
import { ArrowSquareOut, CaretRight } from "~/ui/icons";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/ui/layout/collapsible";
import { ActivityShimmer, ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { InlineButton } from "~/ui/primitives/button";

import { ProjectHandoffDetails } from "./ProjectHandoffDetails";
import type { TimelineHandoff } from "./handoffTypes";
import "./handoff.css";

function renderHandoffCaption(
  handoff: Exclude<TimelineHandoff, { kind: "chapter" }>,
  gt: ReturnType<typeof useGT>,
) {
  switch (handoff.kind) {
    case "model-switch": {
      const fromLabel =
        handoff.fromModelLabel && handoff.fromModelLabel !== handoff.modelLabel
          ? handoff.fromModelLabel
          : undefined;
      if (fromLabel) {
        return (
          <>
            <ProviderMark id={resolveProviderMarkId(fromLabel)} size={13} />
            <span data-slot="handoff-endpoint">{fromLabel}</span>
            <span data-slot="handoff-arrow" aria-hidden="true">
              →
            </span>
            <ProviderMark id={resolveProviderMarkId(handoff.modelLabel)} size={13} />
            <span data-slot="handoff-endpoint" data-target="">
              {handoff.modelLabel}
            </span>
          </>
        );
      }
      return (
        <>
          <ProviderMark id={resolveProviderMarkId(handoff.modelLabel)} size={13} />
          <span>
            {handoff.handoffItems?.length || handoff.summary
              ? gt("Switched to {model}", { model: handoff.modelLabel })
              : gt("Switched to {model} · Continuing current context", {
                  model: handoff.modelLabel,
                })}
          </span>
        </>
      );
    }
    case "segment-switch":
      return (
        <>
          <span>
            {handoff.projectName
              ? gt("Switched to project {project}", { project: handoff.projectName })
              : gt("Started a fresh segment")}
          </span>
          {handoff.reasonLabel && (
            <>
              <span aria-hidden="true" data-slot="handoff-sep">
                ·
              </span>
              <span>{handoff.reasonLabel}</span>
            </>
          )}
        </>
      );
    case "compaction":
      if (handoff.compacting) {
        return (
          <>
            <ThinkingDots />
            <ActivityShimmer active>{gt("Compacting context…")}</ActivityShimmer>
          </>
        );
      }
      return (
        <>
          <span>{gt("Earlier context compacted · Original preserved")}</span>
          {handoff.coveredRange && (
            <>
              <span aria-hidden="true" data-slot="handoff-sep">
                ·
              </span>
              <span data-slot="handoff-range-tag">{handoff.coveredRange}</span>
            </>
          )}
        </>
      );
  }
}

export function TimelineHandoffDivider(
  handoff: TimelineHandoff & {
    readonly projectDetail?: {
      readonly anchorId: AnchorId;
      readonly load: (
        anchorId: AnchorId,
        signal: AbortSignal,
      ) => Promise<TimelineHandoffDetails | undefined>;
      readonly onJump: (target: TimelineHandoffDetails["sources"][number]) => void;
    };
  },
) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { anchorId, load } = handoff.projectDetail ?? {};
  const loadDetails = useCallback(
    (signal: AbortSignal) =>
      load !== undefined && anchorId !== undefined
        ? load(anchorId, signal)
        : Promise.resolve(undefined),
    [load, anchorId],
  );

  if (handoff.kind === "chapter") {
    return (
      <div data-slot="handoff-line">
        <span data-slot="handoff-caption">
          <span>{handoff.title}</span>
          {handoff.timeLabel && (
            <>
              <span aria-hidden="true" data-slot="handoff-sep">
                ·
              </span>
              <span>{handoff.timeLabel}</span>
            </>
          )}
        </span>
      </div>
    );
  }

  const coveredRange = handoff.kind === "compaction" ? handoff.coveredRange : undefined;
  const compacting = handoff.kind === "compaction" && Boolean(handoff.compacting);
  const items = handoff.handoffItems ?? [];
  const hasDetails =
    !compacting &&
    Boolean(handoff.summary || items.length || coveredRange || handoff.projectDetail);
  const caption = renderHandoffCaption(handoff, gt);

  if (!hasDetails) {
    return (
      <div data-slot="handoff-line">
        <span data-slot="handoff-caption" data-compacting={compacting || undefined}>
          {caption}
        </span>
      </div>
    );
  }

  return (
    <Collapsible open={open} onOpenChange={setOpen} data-slot="handoff">
      <div data-slot="handoff-line">
        <CollapsibleTrigger data-slot="handoff-caption" data-trigger="">
          {caption}
          {handoff.kind !== "compaction" && (
            <>
              <span aria-hidden="true" data-slot="handoff-sep">
                ·
              </span>
              <span data-slot="handoff-trigger-detail">
                <T>What carried over</T>
              </span>
            </>
          )}
          <CaretRight data-slot="handoff-caret" size={11} aria-hidden="true" />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <div data-slot="handoff-details">
          {coveredRange && (
            <p data-slot="handoff-range">{gt("Covered range: {range}", { range: coveredRange })}</p>
          )}
          {handoff.summary && <p data-slot="handoff-summary">{handoff.summary}</p>}
          {open && handoff.projectDetail && (
            <ProjectHandoffDetails
              key={handoff.projectDetail.anchorId}
              load={loadDetails}
              onJump={handoff.projectDetail.onJump}
            />
          )}
          {items.length > 0 && (
            <ul role="list">
              {items.map((item) => (
                <li key={item.id} data-slot="handoff-item" data-kind={item.kind}>
                  {item.onJumpToSource ? (
                    <InlineButton
                      tone="muted"
                      onClick={item.onJumpToSource}
                      aria-label={gt("Jump to source: {label}", { label: item.label })}
                    >
                      {item.label}
                      <ArrowSquareOut size={12} aria-hidden="true" />
                    </InlineButton>
                  ) : (
                    <span data-slot="handoff-item-label">{item.label}</span>
                  )}
                  {item.preview && <p data-slot="handoff-item-preview">{item.preview}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
